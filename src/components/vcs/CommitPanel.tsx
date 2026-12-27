/**
 * Source Control sidebar tab. Lists git status for the active project,
 * stages / unstages files, commits with the user's configured signature,
 * and exposes Pull / Push / Fetch buttons.
 *
 * Git only sees the disk, so every action that reads or replaces files saves
 * the open buffers first and stops when one of them cannot be saved.
 *
 * Status refreshes on a 2s timer while the panel is mounted — that's
 * cheap (one libgit2 stat walk in `git_status`) and matches user
 * expectation that the panel reflects the working tree promptly.
 */

import { describeIpcError } from "~/lib/errors";
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronUp,
  GitBranch,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Send,
} from "lucide-solid";
import type { Component, JSX, ParentComponent } from "solid-js";
import { For, Show, createMemo, createResource, createSignal, onCleanup } from "solid-js";

import { Button } from "~/components/primitives/Button";
import { IconButton } from "~/components/primitives/IconButton";
import { reconcileOpenFilesWithDisk, saveAllDirtyFiles } from "~/commands/actions";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import { createRepository, isNotARepository } from "~/commands/git-actions";
import * as ipc from "~/ipc";
import { holdAutosave } from "~/lib/autosave/save-queue";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { project } from "~/stores/editor-store";
import { bumpGitState } from "~/stores/git-store";

const POLL_INTERVAL_MS = 2_000;

type GitAction = "stage" | "commit" | "push" | "pull" | "fetch" | "init";

const FAILED: Record<GitAction, string> = {
  stage: "Staging failed",
  commit: "Commit failed",
  push: "Push failed",
  pull: "Pull failed",
  fetch: "Fetch failed",
  init: "Couldn't create a repository",
};

const commits = (n: number): string => `${n} commit${n === 1 ? "" : "s"}`;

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

  const [status, { refetch }] = createResource(
    () => [project()?.rootPath, refreshTick()] as const,
    async ([rootPath]): Promise<ipc.GitStatusSummary | { kind: "not-a-repo" } | null> => {
      if (!rootPath) return null;
      try {
        const result = await ipc.gitStatus(rootPath);
        // Clear on success: this runs on a 2s heartbeat, so a single transient
        // failure (an index.lock held by a concurrent git command, a brief
        // network hiccup) otherwise left a permanent error banner that no later
        // successful poll could ever retract.
        setPollError(null);
        return result;
      } catch (err) {
        const msg = describeIpcError(err);
        if (isNotARepository(msg)) {
          setPollError(null);
          return { kind: "not-a-repo" };
        }
        setPollError(msg);
        return null;
      }
    },
  );

  // Heartbeat. Unmounting covers sidebar-tab hiding; the document.hidden
  // guard covers a minimized window, where the panel stays mounted and
  // would otherwise keep walking the worktree every 2s.
  const handle = setInterval(() => {
    if (!document.hidden) setRefreshTick((t) => t + 1);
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

  const run = async (kind: GitAction, action: (root: string) => Promise<void>) => {
    const root = project()?.rootPath;
    if (!root || busy()) return;
    setActionError(null);
    setBusy(kind);
    try {
      await action(root);
      // The branch pill in the top bar shows the same counts.
      bumpGitState();
      await refetch();
    } catch (err) {
      const message = describeIpcError(err);
      setActionError(message);
      // Switching sidebar tabs unmounts the panel, and the error with it.
      if (closed) notifyError(FAILED[kind], message);
    } finally {
      setBusy("");
    }
  };

  const handleStage = (paths: string[]) =>
    run("stage", async (root) => {
      await saveAllDirtyFiles();
      await ipc.gitStage(root, paths);
    });

  const handleUnstage = (paths: string[]) =>
    run("stage", (root) => ipc.gitUnstage(root, paths));

  const handleCommit = () =>
    run("commit", async (root) => {
      const text = message().trim();
      if (!text) throw new Error("Commit message is required.");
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
        "Committed",
        newer.length > 0
          ? `Edits made after staging are not part of this commit: ${newer.map((f) => f.path).join(", ")}. Stage and commit them separately.`
          : undefined,
      );
    });

  const handlePush = () =>
    run("push", async (root) => {
      const { upstream, created, commits: sent } = await ipc.gitPush(root);
      if (created) notifySuccess("Published the branch", `It is now on the remote as ${upstream}.`);
      else if (sent > 0) notifySuccess(`Pushed ${commits(sent)}`, `To ${upstream}.`);
      else notifyInfo("Already up to date", `${upstream} has all your commits.`);
    });

  const handlePull = () =>
    run("pull", async (root) => {
      // Until the tabs show the pulled text, an autosave would write the old
      // text back over it.
      const release = holdAutosave();
      try {
        await saveAllDirtyFiles();
        let result: ipc.GitPullResult;
        try {
          result = await ipc.gitPull(root);
        } finally {
          await reconcileOpenFilesWithDisk(root);
        }
        notifyLocalPathsChanged(root, { changed: result.changed, removed: result.removed });
        if (result.commits > 0) {
          notifySuccess(`Pulled ${commits(result.commits)}`, `From ${result.upstream}.`);
        } else {
          notifyInfo("Already up to date", `${result.upstream} has nothing new for this branch.`);
        }
      } finally {
        release();
      }
    });

  const handleFetch = () =>
    run("fetch", async (root) => {
      const { remote, updated } = await ipc.gitFetch(root);
      const behind = (await ipc.gitStatus(root).catch(() => null))?.behind ?? 0;
      if (behind > 0) {
        notifySuccess(`${commits(behind)} to pull`, `Fetched from ${remote}. Pull to get them.`);
      } else if (updated > 0) {
        notifySuccess(`Fetched from ${remote}`, "Nothing new for this branch.");
      } else {
        notifyInfo("Already up to date", `${remote} has nothing new.`);
      }
    });

  const handleInit = () => run("init", createRepository);

  return (
    <div class="flex h-full flex-col">
      <Show
        when={!isNotRepo()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
            <GitBranch size={28} class="text-fg-3/60" />
            <div class="text-fg-2">This project isn't a git repo yet.</div>
            <Button variant="primary" size="sm" onClick={handleInit} loading={busy() === "init"}>
              Initialize repository
            </Button>
          </div>
        }
      >
        <BranchHeader summary={summary()} onPush={handlePush} onPull={handlePull} onFetch={handleFetch} busy={busy()} />

        <div class="flex-1 overflow-auto scroll">
          <Show when={stagedFiles().length > 0}>
            <FileSection
              title="Staged"
              files={stagedFiles()}
              badge={(file) => ({ kind: file.staged, untracked: false })}
              busy={busy() !== ""}
              actionIcon={<Minus class="ui-icon-sm" />}
              actionLabel="Unstage"
              onAction={(path) => handleUnstage([path])}
            />
          </Show>
          <Show when={unstagedFiles().length > 0}>
            <FileSection
              title="Changes"
              files={unstagedFiles()}
              badge={(file) => ({
                kind: file.untracked ? "added" : file.unstaged,
                untracked: file.untracked,
              })}
              busy={busy() !== ""}
              onStageAll={() => handleStage([])}
              actionIcon={<Plus class="ui-icon-sm" />}
              actionLabel="Stage"
              onAction={(path) => handleStage([path])}
            />
          </Show>
          <Show when={(summary()?.files.length ?? 0) === 0}>
            <div class="px-4 py-6 text-center text-sm text-fg-3">
              Working tree clean.
            </div>
          </Show>
        </div>

        <div class="flex-shrink-0 border-t border-glass-stroke px-2.5 py-2">
          <textarea
            placeholder="Commit message"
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
              disabled={
                stagedFiles().length === 0 || !message().trim() || busy() !== ""
              }
              onClick={handleCommit}
            >
              {busy() === "commit" ? "Committing…" : "Commit"}
            </Button>
          </div>
          <Show when={error()}>
            <div class="mt-2 select-text text-xs text-[var(--color-err)]">{error()}</div>
          </Show>
        </div>
      </Show>
    </div>
  );
};

const BranchHeader: Component<{
  summary: ipc.GitStatusSummary | null;
  busy: "" | GitAction;
  onPush: () => void;
  onPull: () => void;
  onFetch: () => void;
}> = (props) => (
  <div class="flex flex-shrink-0 items-center gap-2 border-b border-glass-stroke px-2.5 py-2">
    <GitBranch class="ui-icon-sm text-fg-3" />
    <span class="mono text-sm text-fg-1">
      {props.summary && (props.summary.branch ?? "(detached)")}
    </span>
    <Show when={props.summary?.upstream}>
      <span class="ml-1 flex items-center gap-1 text-[10px] text-fg-3">
        <Show when={(props.summary?.ahead ?? 0) > 0}>
          <ChevronUp class="ui-icon-sm" />
          <span>{props.summary?.ahead}</span>
        </Show>
        <Show when={(props.summary?.behind ?? 0) > 0}>
          <ChevronDown class="ui-icon-sm" />
          <span>{props.summary?.behind}</span>
        </Show>
      </span>
    </Show>
    <div class="ml-auto flex items-center gap-1">
      <RemoteButton label="Fetch" action="fetch" busy={props.busy} onClick={props.onFetch}>
        <RefreshCw class="ui-icon-sm" />
      </RemoteButton>
      <RemoteButton label="Pull" action="pull" busy={props.busy} onClick={props.onPull}>
        <ArrowDown class="ui-icon-sm" />
      </RemoteButton>
      <RemoteButton label="Push" action="push" busy={props.busy} onClick={props.onPush}>
        <Send class="ui-icon-sm" />
      </RemoteButton>
    </div>
  </div>
);

const RemoteButton: ParentComponent<{
  label: string;
  action: GitAction;
  busy: "" | GitAction;
  onClick: () => void;
}> = (props) => (
  <IconButton label={props.label} onClick={props.onClick} disabled={props.busy !== ""}>
    <Show when={props.busy === props.action} fallback={props.children}>
      <Loader2 class="ui-icon-sm animate-spin" />
    </Show>
  </IconButton>
);

const FileSection: Component<{
  title: string;
  files: ipc.GitFileStatus[];
  /** What this list has to say about the file; the other list may differ. */
  badge: (file: ipc.GitFileStatus) => { kind: ipc.GitChangeKind; untracked: boolean };
  busy: boolean;
  onStageAll?: () => void;
  actionIcon: JSX.Element;
  actionLabel: string;
  onAction: (path: string) => void;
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
            Stage all
          </button>
        )}
      </Show>
    </div>
    <For each={props.files}>
      {(file) => (
        <div class="flex items-center gap-2 border-t border-glass-stroke/40 px-3 py-1.5">
          <ChangeKindBadge {...props.badge(file)} />
          <span class="mono select-text truncate text-sm text-fg-1">{file.path}</span>
          <IconButton
            class="ml-auto"
            size="sm"
            label={`${props.actionLabel} ${file.path}`}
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

const KIND_LABEL: Record<ipc.GitChangeKind, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  typechange: "T",
  none: "",
};

const KIND_COLOR: Record<ipc.GitChangeKind, string> = {
  added: "var(--color-ok)",
  modified: "var(--color-warn)",
  deleted: "var(--color-err)",
  renamed: "var(--color-accent-2)",
  typechange: "var(--color-warn)",
  none: "var(--color-fg-3)",
};

const ChangeKindBadge: Component<{ kind: ipc.GitChangeKind; untracked: boolean }> = (props) => (
  <span
    class="mono inline-flex h-4 w-4 items-center justify-center rounded text-[10px] font-semibold"
    style={{
      color: KIND_COLOR[props.kind],
      background: `color-mix(in srgb, ${KIND_COLOR[props.kind]} 13%, transparent)`,
    }}
    title={props.untracked ? "Untracked" : props.kind}
  >
    {props.untracked ? "U" : KIND_LABEL[props.kind]}
  </span>
);
