/**
 * Source Control sidebar tab: the current branch and the way to another one,
 * Pull / Push / Fetch, and two lists. "Changes" is the git status of the active
 * project, to stage and commit; "History" is the commits of the branch. A file in
 * either opens as a comparison, where its change can be taken back.
 *
 * Git only sees the disk, so every action that reads or replaces files saves
 * the open buffers first and stops when one of them cannot be saved.
 *
 * Status refreshes on a 2s timer while the panel is mounted — that's
 * cheap (one libgit2 stat walk in `git_status`) and matches user
 * expectation that the panel reflects the working tree promptly.
 */

import { describeIpcError, ipcErrorText } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { Tabs } from "@kobalte/core/tabs";
import {
  ArrowDown,
  Check,
  GitBranch,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Send,
} from "lucide-solid";
import type { Component, JSX, ParentComponent } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
  onCleanup,
} from "solid-js";

import { BranchMenu } from "./BranchMenu";
import { ChangeKindBadge } from "./ChangeKindBadge";
import { CommitHistory } from "./CommitHistory";
import { FileChangeDialog, type FileChange } from "./FileChangeDialog";
import { Button } from "~/components/primitives/Button";
import { IconButton } from "~/components/primitives/IconButton";
import { saveAllDirtyFiles } from "~/commands/actions";
import {
  createRepository,
  isNotARepository,
  replacingFiles,
  switchBranch,
} from "~/commands/git-actions";
import { type Msg, msg, t, tn, tr } from "~/i18n";
import * as ipc from "~/ipc";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { project } from "~/stores/editor-store";
import { bumpGitState } from "~/stores/git-store";

const POLL_INTERVAL_MS = 2_000;

type GitAction =
  | "stage"
  | "unstage"
  | "commit"
  | "push"
  | "pull"
  | "fetch"
  | "init"
  | "switch"
  | "branch"
  | "file";

const FAILED: Record<GitAction, Msg> = {
  stage: msg("Staging failed"),
  unstage: msg("Unstaging failed"),
  commit: msg("Commit failed"),
  push: msg("Push failed"),
  pull: msg("Pull failed"),
  fetch: msg("Fetch failed"),
  init: msg("Couldn't create a repository"),
  switch: msg("Couldn't switch the branch"),
  branch: msg("Couldn't create the branch"),
  file: msg("Couldn't change the file"),
};

const RUNNING = { fetch: msg("Fetching…"), pull: msg("Pulling…"), push: msg("Pushing…") };

const toPush = (n: number): string => tn(n, "{n} commit to push", "{n} commits to push");
const toPull = (n: number): string => tn(n, "{n} commit to pull", "{n} commits to pull");

export const CommitPanel: Component = () => {
  const [refreshTick, setRefreshTick] = createSignal(0);
  const [message, setMessage] = createSignal("");
  const [busy, setBusy] = createSignal<"" | GitAction>("");
  // Two owners, two signals: the 2s heartbeat may only retract errors IT
  // raised — a commit/push failure (missing gitconfig identity, no credential
  // helper) must stay visible until the next action, or the very next
  // successful status poll wipes the message before the user can read it.
  const [pollError, setPollError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const error = () => actionError() ?? pollError();

  let shownRoot: string | undefined;
  const [status, { refetch }] = createResource(
    () => [project()?.rootPath, refreshTick()] as const,
    async ([rootPath], { value }): Promise<ipc.GitStatusSummary | { kind: "not-a-repo" } | null> => {
      if (!rootPath) return null;
      try {
        const result = await ipc.gitStatus(rootPath);
        // Clear on success: this runs on a 2s heartbeat, so a single transient
        // failure (an index.lock held by a concurrent git command, a brief
        // network hiccup) otherwise left a permanent error banner that no later
        // successful poll could ever retract.
        setPollError(null);
        shownRoot = rootPath;
        return result;
      } catch (err) {
        if (isNotARepository(ipcErrorText(err))) {
          setPollError(null);
          return { kind: "not-a-repo" };
        }
        setPollError(describeIpcError(err));
        // What was last known stays up next to the error. Taking it away would
        // close an open menu over a lock that is gone a moment later.
        return shownRoot === rootPath ? (value ?? null) : null;
      }
    },
  );

  // Heartbeat. Unmounting covers sidebar-tab hiding; the document.hidden
  // guard covers a minimized window, where the panel stays mounted and
  // would otherwise keep walking the worktree every 2s.
  const handle = setInterval(() => {
    // A large repository can take longer than one tick to look through.
    if (!document.hidden && !status.loading) setRefreshTick((n) => n + 1);
  }, POLL_INTERVAL_MS);
  let closed = false;
  onCleanup(() => {
    closed = true;
    clearInterval(handle);
  });

  // Compared by value: every poll returns new objects, and rebuilding the rows
  // for an unchanged status would drop keyboard focus and close tooltips.
  const summary = createMemo<ipc.GitStatusSummary | null>(
    () => {
      const s = status();
      if (!s) return null;
      if ("kind" in s) return null;
      return s;
    },
    null,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  const isNotRepo = createMemo(() => {
    const s = status();
    return s !== null && s !== undefined && "kind" in s && s.kind === "not-a-repo";
  });

  const stagedFiles = createMemo(() =>
    (summary()?.files ?? []).filter((f) => f.staged !== "none"),
  );
  // A file staged and then edited again belongs in both lists: the commit takes
  // the staged text, and the newer edits can only be staged from here.
  const unstagedFiles = createMemo(() =>
    (summary()?.files ?? []).filter((f) => f.unstaged !== "none" || f.untracked),
  );

  /** Run one action at a time and look again afterwards. Rejects on failure. */
  const perform = async (kind: GitAction, action: (root: string) => Promise<void>) => {
    const root = project()?.rootPath;
    if (!root) return;
    setActionError(null);
    setBusy(kind);
    try {
      await action(root);
      // The branch pill in the top bar shows the same counts.
      bumpGitState();
      await refetch();
    } finally {
      setBusy("");
    }
  };

  const run = async (kind: GitAction, action: (root: string) => Promise<void>) => {
    if (busy()) return;
    try {
      await perform(kind, action);
    } catch (err) {
      const message = describeIpcError(err);
      setActionError(message);
      // Switching sidebar tabs unmounts the panel, and the error with it.
      if (closed) notifyError(tr(FAILED[kind]), message);
    }
  };

  const handleStage = (paths: string[]) =>
    run("stage", async (root) => {
      await saveAllDirtyFiles();
      await ipc.gitStage(root, paths);
    });

  const handleUnstage = (paths: string[]) =>
    run("unstage", (root) => ipc.gitUnstage(root, paths));

  const handleCommit = () =>
    run("commit", async (root) => {
      const text = message().trim();
      if (!text) throw new Error(t("Commit message is required."));
      await saveAllDirtyFiles();
      const committed = new Set(stagedFiles().map((f) => f.path));
      await ipc.gitCommit(root, text);
      setMessage("");
      // The commit is made: failing to look again must not read as a failure.
      const after = await ipc.gitStatus(root).catch(() => null);
      const newer = (after?.files ?? []).filter(
        (f) => committed.has(f.path) && f.unstaged !== "none",
      );
      notifySuccess(
        t("Committed"),
        newer.length > 0
          ? t(
              "Edits made after staging are not part of this commit: {files}. Stage and commit them separately.",
              { files: newer.map((f) => f.path).join(", ") },
            )
          : undefined,
      );
    });

  const handlePush = () =>
    run("push", async (root) => {
      const { upstream, created, commits: sent } = await ipc.gitPush(root);
      const branch = { branch: upstream };
      if (created) {
        notifySuccess(t("Published the branch"), t("It is now on the remote as {branch}.", branch));
      } else if (sent > 0) {
        notifySuccess(tn(sent, "Pushed {n} commit", "Pushed {n} commits"), t("To {branch}.", branch));
      } else {
        notifyInfo(t("Already up to date"), t("{branch} has all your commits.", branch));
      }
    });

  const handlePull = () =>
    run("pull", async (root) => {
      const result = await replacingFiles(root, () => ipc.gitPull(root));
      const branch = { branch: result.upstream };
      if (result.commits > 0) {
        notifySuccess(
          tn(result.commits, "Pulled {n} commit", "Pulled {n} commits"),
          t("From {branch}.", branch),
        );
      } else {
        notifyInfo(t("Already up to date"), t("{branch} has nothing new for this branch.", branch));
      }
    });

  const handleSwitch = (branch: ipc.GitBranch) =>
    run("switch", async (root) => {
      await switchBranch(root, branch);
      const left = (await ipc.gitStatus(root).catch(() => null))?.files ?? [];
      notifySuccess(
        t("Switched to {branch}", { branch: branch.name }),
        left.length > 0 ? t("Changes you have not committed came along.") : undefined,
      );
    });

  const handleCreateBranch = (name: string) =>
    perform("branch", async (root) => {
      await ipc.gitBranchCreate(root, name, true);
      notifySuccess(
        t("Created the branch {branch}", { branch: name }),
        t("Your next commits go to it."),
      );
    });

  const handleFetch = () =>
    run("fetch", async (root) => {
      const { remote, updated } = await ipc.gitFetch(root);
      const behind = (await ipc.gitStatus(root).catch(() => null))?.behind ?? 0;
      if (behind > 0) {
        notifySuccess(toPull(behind), t("Fetched from {remote}. Pull to get them.", { remote }));
      } else if (updated > 0) {
        notifySuccess(t("Fetched from {remote}", { remote }), t("Nothing new for this branch."));
      } else {
        notifyInfo(t("Already up to date"), t("{remote} has nothing new.", { remote }));
      }
    });

  const handleInit = () => run("init", createRepository);

  const [change, setChange] = createSignal<FileChange | null>(null);
  const openChange = (change: DistributiveOmit<FileChange, "root">) => {
    const root = project()?.rootPath;
    if (root) setChange({ root, ...change });
  };
  // The panel stays when another project opens, for example from the file
  // manager. A question about the one before must not be answered in it.
  createEffect(
    on(() => project()?.rootPath, () => setChange(null), { defer: true }),
  );

  return (
    <div class="flex h-full flex-col">
      <Show
        when={!isNotRepo()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
            <GitBranch size={28} class="text-fg-3/60" />
            <div class="text-fg-2">{t("This project isn't a git repo yet.")}</div>
            <Button
              variant="primary"
              size="sm"
              onClick={() => inBackground(handleInit())}
              loading={busy() === "init"}
            >
              {t("Initialize repository")}
            </Button>
          </div>
        }
      >
        <div class="flex-shrink-0 border-b border-glass-stroke px-2 py-1.5">
          <div class="flex items-center gap-2">
            <Show when={summary()}>
              {(s) => (
                <BranchMenu
                  root={project()?.rootPath ?? ""}
                  branch={s().branch}
                  hasCommits={s().head !== null}
                  busy={busy() !== ""}
                  onSwitch={(branch) => inBackground(handleSwitch(branch))}
                  onCreate={handleCreateBranch}
                />
              )}
            </Show>
            <div class="ml-auto flex flex-shrink-0 items-center gap-1">
              <RemoteButton
                label={t("Fetch")}
                action="fetch"
                busy={busy()}
                onClick={() => inBackground(handleFetch())}
              >
                <RefreshCw class="ui-icon-sm" />
              </RemoteButton>
              <RemoteButton
                label={t("Pull")}
                action="pull"
                busy={busy()}
                onClick={() => inBackground(handlePull())}
              >
                <ArrowDown class="ui-icon-sm" />
              </RemoteButton>
              <RemoteButton
                label={t("Push")}
                action="push"
                busy={busy()}
                onClick={() => inBackground(handlePush())}
              >
                <Send class="ui-icon-sm" />
              </RemoteButton>
            </div>
          </div>
          <Show when={distance(summary())}>
            {(text) => (
              <div
                class="px-1.5 pb-0.5 text-xs text-fg-3"
                title={t("Compared with {branch}, as of the last fetch", {
                  branch: summary()?.upstream ?? "",
                })}
              >
                {text()}
              </div>
            )}
          </Show>
        </div>

        <Tabs class="flex min-h-0 flex-1 flex-col" defaultValue="changes">
          <Tabs.List
            aria-label={t("Source control")}
            class="mx-2 my-1.5 flex flex-shrink-0 items-center gap-1 rounded-md p-0.5"
            style={{ background: "var(--color-control-fill)" }}
          >
            <Tabs.Trigger value="changes" class={TAB}>
              {t("Changes")}
            </Tabs.Trigger>
            <Tabs.Trigger value="history" class={TAB}>
              {t("History")}
            </Tabs.Trigger>
          </Tabs.List>

          <Tabs.Content value="changes" class="flex min-h-0 flex-1 flex-col outline-none">
            <div class="flex-1 overflow-auto scroll">
              <Show when={stagedFiles().length > 0}>
                <FileSection
                  title={t("Staged")}
                  files={stagedFiles()}
                  badge={(file) => ({ kind: file.staged, untracked: false })}
                  busy={busy() !== ""}
                  actionIcon={<Minus class="ui-icon-sm" />}
                  actionLabel={(file) => t("Unstage {file}", { file })}
                  onAction={(path) => inBackground(handleUnstage([path]))}
                  onOpen={(file) => openChange({ from: "index", path: file.path })}
                />
              </Show>
              <Show when={unstagedFiles().length > 0}>
                <FileSection
                  title={t("Changes")}
                  files={unstagedFiles()}
                  badge={(file) => ({
                    kind: file.untracked ? "added" : file.unstaged,
                    untracked: file.untracked,
                  })}
                  busy={busy() !== ""}
                  onStageAll={() => inBackground(handleStage([]))}
                  actionIcon={<Plus class="ui-icon-sm" />}
                  actionLabel={(file) => t("Stage {file}", { file })}
                  onAction={(path) => inBackground(handleStage([path]))}
                  onOpen={(file) =>
                    openChange({
                      from: "disk",
                      path: file.path,
                      kind: file.unstaged,
                      untracked: file.untracked,
                      staged: file.staged !== "none",
                    })
                  }
                />
              </Show>
              <Show when={(summary()?.more ?? 0) > 0}>
                <div class="px-3 py-2 text-xs leading-relaxed text-fg-3">
                  {tn(
                    summary()?.more ?? 0,
                    "{n} more changed file is not listed. Stage all includes it.",
                    "{n} more changed files are not listed. Stage all includes them.",
                  )}
                </div>
              </Show>
              <Show when={summary()?.files.length === 0}>
                <div class="px-4 py-6 text-center text-sm text-fg-3">
                  {t("Nothing has changed since the last commit.")}
                </div>
              </Show>
            </div>

            <div class="flex-shrink-0 border-t border-glass-stroke px-2.5 py-2">
              <textarea
                placeholder={t("Commit message")}
                aria-label={t("Commit message")}
                value={message()}
                onInput={(e) => setMessage(e.currentTarget.value)}
                rows={2}
                class="glass-inset w-full resize-none rounded-md px-2.5 py-1.5 text-sm text-fg-1 placeholder:text-fg-2 outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)]"
              />
              <div class="mt-2 flex items-center gap-1.5">
                <Button
                  variant="primary"
                  size="sm"
                  class="flex-1"
                  leadingIcon={<Check class="ui-icon-sm" />}
                  loading={busy() === "commit"}
                  disabled={
                    stagedFiles().length === 0 || !message().trim() || busy() !== ""
                  }
                  onClick={() => inBackground(handleCommit())}
                >
                  {busy() === "commit" ? t("Committing…") : t("Commit##make a commit")}
                </Button>
              </div>
            </div>
          </Tabs.Content>

          <Tabs.Content value="history" class="min-h-0 flex-1 overflow-auto scroll outline-none">
            <Show when={summary()}>
              {(s) => (
                <CommitHistory
                  root={project()?.rootPath ?? ""}
                  head={s().head}
                  onOpenFile={(commit, detail, file) =>
                    openChange({ from: "commit", commit, parent: detail.parent, ...file })
                  }
                />
              )}
            </Show>
          </Tabs.Content>
        </Tabs>

        <Show when={error()}>
          <div
            role="alert"
            class="max-h-[30%] flex-shrink-0 select-text overflow-auto scroll border-t border-glass-stroke px-2.5 py-2 text-xs text-[var(--color-err)]"
          >
            {error()}
          </div>
        </Show>
        <FileChangeDialog
          change={change()}
          busy={busy() !== ""}
          perform={(action) => perform("file", action)}
          onClose={() => setChange(null)}
        />
      </Show>
    </div>
  );
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

const TAB =
  "flex-1 rounded px-2 py-1 text-xs font-medium text-fg-3 outline-none hover:text-fg-2 focus-visible:ring-1 focus-visible:ring-[var(--color-accent-1)] data-[selected]:bg-[var(--color-control-fill-hover)] data-[selected]:text-fg-1";

/** How far the branch and its twin on the remote are apart, in words. */
const distance = (s: ipc.GitStatusSummary | null): string | null => {
  if (!s?.upstream) return null;
  const parts = [
    s.ahead > 0 && toPush(s.ahead),
    s.behind > 0 && toPull(s.behind),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
};

const RemoteButton: ParentComponent<{
  label: string;
  action: keyof typeof RUNNING;
  busy: "" | GitAction;
  onClick: () => void;
}> = (props) => {
  const running = () => props.busy === props.action;
  return (
    <IconButton
      label={running() ? tr(RUNNING[props.action]) : props.label}
      onClick={props.onClick}
      // The one that runs keeps the focus. Pressing it again does nothing.
      disabled={props.busy !== "" && !running()}
      aria-busy={running() || undefined}
    >
      <Show when={running()} fallback={props.children}>
        <Loader2 class="ui-icon-sm animate-spin" />
      </Show>
    </IconButton>
  );
};

const FileSection: Component<{
  title: string;
  files: ipc.GitFileStatus[];
  /** What this list has to say about the file; the other list may differ. */
  badge: (file: ipc.GitFileStatus) => { kind: ipc.GitChangeKind; untracked: boolean };
  busy: boolean;
  onStageAll?: () => void;
  actionIcon: JSX.Element;
  actionLabel: (path: string) => string;
  onAction: (path: string) => void;
  onOpen: (file: ipc.GitFileStatus) => void;
}> = (props) => (
  <section class="border-b border-glass-stroke" aria-label={props.title}>
    <div class="label-xs flex items-center gap-2 bg-[var(--color-control-fill)]/50 px-3 py-1.5 text-fg-3">
      <span>{props.title}</span>
      <span class="mono text-fg-3">{props.files.length}</span>
      <Show when={props.onStageAll}>
        {(stageAll) => (
          <button
            type="button"
            class="lift ml-auto rounded px-1.5 py-0.5 enabled:hover:bg-[var(--color-control-fill)] enabled:hover:text-fg-1 disabled:opacity-[var(--ui-disabled-opacity)]"
            disabled={props.busy}
            onClick={() => stageAll()()}
          >
            {t("Stage all")}
          </button>
        )}
      </Show>
    </div>
    <For each={props.files}>
      {(file) => (
        <div class="flex items-center gap-2 border-t border-glass-stroke/40 px-3 py-1.5">
          <ChangeKindBadge {...props.badge(file)} />
          <button
            type="button"
            title={t("Show what changed in {file}", { file: file.path })}
            onClick={() => props.onOpen(file)}
            class="mono min-w-0 flex-1 truncate rounded text-left text-sm text-fg-1 hover:text-[var(--color-accent-1)]"
          >
            {file.path}
          </button>
          <IconButton
            size="sm"
            label={props.actionLabel(file.path)}
            disabled={props.busy}
            onClick={() => props.onAction(file.path)}
          >
            {props.actionIcon}
          </IconButton>
        </div>
      )}
    </For>
  </section>
);
