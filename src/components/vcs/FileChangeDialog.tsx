import { RotateCcw, Trash2, Undo2 } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Match, Show, Switch, createEffect, createMemo, createResource, createSignal, on } from "solid-js";

import { DiffView, isSameText } from "~/components/editor/DiffView";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { restoreFile, trashNewFile } from "~/commands/git-actions";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { notifyError, notifySuccess } from "~/lib/toast";
import { absoluteStamp } from "~/lib/time";
import { openFiles } from "~/stores/editor-store";

/** A change of one file: one that is not committed yet, or a commit's. */
export type FileChange = { root: string; path: string } & (
  | {
      from: "disk";
      kind: ipc.GitChangeKind;
      untracked: boolean;
      /** Something of it is staged, so that is what a discard goes back to. */
      staged: boolean;
    }
  | { from: "index" }
  | {
      from: "commit";
      kind: ipc.GitChangeKind;
      oldPath: string | null;
      commit: ipc.GitCommit;
      parent: string | null;
    }
);

const textOf = (side: ipc.GitFileSide | null | undefined): string => side?.text ?? "";

const isReadable = (side: ipc.GitFileSide | null): boolean => !side || side.kind === "text";

const isLossy = (side: ipc.GitFileSide | null | undefined): boolean =>
  !!side && "lossy" in side && side.lossy;

const looksSame = (a: ipc.GitFileSide | null, b: ipc.GitFileSide | null): boolean =>
  a?.kind === "text" && b?.kind === "text" && isSameText(a.text, b.text);

/** Whether Project history can hold the file on disk. It keeps UTF-8 text only. */
const canBeKept = (side: ipc.GitFileSide | null): boolean =>
  (side?.kind === "text" || side?.kind === "large") && !isLossy(side);

/** What the file holds now, as the user sees it: the tab before the disk. */
const current = (path: string, disk: ipc.GitFileSide | null): ipc.GitFileSide | null => {
  const tab = openFiles().find((f) => f.relPath === path);
  return tab?.dirty ? { kind: "text", text: tab.content, lossy: false } : disk;
};

/**
 * One change as a comparison, with the way back: an uncommitted change can be
 * discarded, and a commit's version can be restored. Both ask first, below the
 * text that would be lost.
 */
export const FileChangeDialog: Component<{
  change: FileChange | null;
  busy: boolean;
  /** Run an action of the panel. Rejects when it fails. */
  perform: (action: () => Promise<void>) => Promise<void>;
  onClose: () => void;
}> = (props) => {
  const [confirming, setConfirming] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  let footer: HTMLDivElement | undefined;

  createEffect(
    on(
      () => props.change,
      () => {
        setConfirming(false);
        setFailure(null);
      },
    ),
  );
  // The button that was pressed is gone after this step. Start on the safe one.
  createEffect(
    on(
      confirming,
      () => queueMicrotask(() => footer?.querySelector("button")?.focus()),
      { defer: true },
    ),
  );

  const [diff] = createResource(
    () => props.change,
    async (change): Promise<ipc.GitFileDiff> => {
      const { root, path } = change;
      if (change.from === "commit") {
        return ipc.gitFileDiff(root, {
          path,
          oldPath: change.oldPath,
          commit: change.commit.oid,
        });
      }
      if (change.from === "index") return ipc.gitFileDiff(root, { path, staged: true });
      const sides = await ipc.gitFileDiff(root, { path });
      return { ...sides, after: current(path, sides.after) };
    },
  );

  // Null until the texts of this change are there; the resource itself still has
  // those of the one before.
  const sides = () => (diff.loading || diff.error ? null : (diff() ?? null));

  // The version a commit offers. For a file it deleted, that is the one before.
  const offered = createMemo(() => {
    const change = props.change;
    const texts = sides();
    if (change?.from !== "commit" || !texts) return null;
    const deleted = change.kind === "deleted";
    const commit = deleted ? change.parent : change.commit.oid;
    const side = deleted ? texts.before : texts.after;
    return commit && side && side.kind !== "other" ? { commit, side } : null;
  });
  const [present] = createResource(
    () => confirming() && props.change?.from === "commit" && props.change,
    async (change) => {
      const { after } = await ipc.gitFileDiff(change.root, { path: change.path });
      return { side: current(change.path, after) };
    },
  );

  const finish = async (action: () => Promise<void>, title: string, detail?: string) => {
    const change = props.change;
    setFailure(null);
    try {
      await props.perform(action);
    } catch (e) {
      if (props.change === change) setFailure(describeIpcError(e));
      else notifyError(t("Couldn't change {file}", { file: change?.path ?? "" }), describeIpcError(e));
      return;
    }
    notifySuccess(title, detail);
    // It may have been closed by hand, and another one opened, while this ran.
    if (props.change === change) props.onClose();
  };

  const keptNote = (side: ipc.GitFileSide | null): string =>
    canBeKept(side)
      ? t("The text you have now stays available in Project history.")
      : t("The current file cannot be kept in Project history, because it is not plain UTF-8 text. You cannot undo this.");

  const discard = (change: FileChange, texts: ipc.GitFileDiff) => {
    const keep = canBeKept(texts.after);
    const file = change.path;
    inBackground(finish(
      () => restoreFile(change.root, change.path, null, keep),
      texts.after ? t("Discarded your changes to {file}", { file }) : t("Brought back {file}", { file }),
      keep ? t("The text you had is in Project history.") : undefined,
    ));
  };

  const restore = (change: FileChange) => {
    const version = offered();
    const now = present();
    if (!version || !now) return;
    const keep = canBeKept(now.side);
    inBackground(finish(
      () => restoreFile(change.root, change.path, version.commit, keep),
      t("Restored {file}", { file: change.path }),
      keep
        ? t("It is an uncommitted change now. The text you had is in Project history.")
        : t("It is an uncommitted change now."),
    ));
  };

  const title = () => {
    const change = props.change;
    if (!change) return "";
    if (confirming()) {
      const file = change.path;
      if (change.from === "commit") return t("Restore {file}?", { file });
      if (change.from === "disk") {
        return change.untracked
          ? t("Delete {file}?", { file })
          : t("Discard your changes to {file}?", { file });
      }
    }
    return change.path;
  };
  const description = () => {
    const change = props.change;
    if (!change) return "";
    switch (change.from) {
      case "commit": {
        const { message, authorName, timestamp } = change.commit;
        const when = absoluteStamp(timestamp * 1000);
        return confirming()
          ? t("The version of {when}.", { when })
          : t('Changed in "{message}" by {author}, {when}.', { message, author: authorName, when });
      }
      case "index":
        return t("Staged: this goes into the next commit.");
      case "disk":
        if (change.untracked) {
          return change.staged
            ? t("Its deletion is staged, but the project has the file again.")
            : t("A new file that is not in any commit.");
        }
        if (change.kind === "deleted") return t("Deleted since the last commit.");
        return change.staged ? t("Changed since you staged it.") : t("Changed since the last commit.");
    }
  };

  const isStaged = () => props.change?.from === "disk" && props.change.staged;

  const buttons = (): JSX.Element => (
    <Switch>
      <Match when={!confirming()}>
        <Button variant="ghost" size="sm" onClick={() => props.onClose()}>
          {t("Close")}
        </Button>
        <Show when={props.change?.from === "disk" && sides() ? props.change : null}>
          {(change) => (
            <Show
              when={sides()!.after}
              fallback={
                <Button
                  variant="primary"
                  size="sm"
                  leadingIcon={<RotateCcw size={14} />}
                  disabled={props.busy}
                  onClick={() => discard(change(), sides()!)}
                >
                  {t("Bring the file back")}
                </Button>
              }
            >
              <Show when={sides()!.after!.kind !== "other"}>
                <Button
                  size="sm"
                  leadingIcon={sides()!.before ? <Undo2 size={14} /> : <Trash2 size={14} />}
                  onClick={() => setConfirming(true)}
                >
                  {sides()!.before ? t("Discard changes…") : t("Delete file…")}
                </Button>
              </Show>
            </Show>
          )}
        </Show>
        <Show when={offered()}>
          <Button
            size="sm"
            leadingIcon={<RotateCcw size={14} />}
            onClick={() => setConfirming(true)}
          >
            {t("Restore this version…")}
          </Button>
        </Show>
      </Match>
      <Match when={props.change}>
        {(change) => (
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              {change().from === "commit"
                ? t("Back")
                : sides()!.before
                  ? t("Keep my changes")
                  : t("Keep the file")}
            </Button>
            <Show
              when={change().from === "commit"}
              fallback={
                <Button
                  variant="danger"
                  size="sm"
                  loading={props.busy}
                  onClick={() => {
                    if (sides()!.before) discard(change(), sides()!);
                    else {
                      inBackground(finish(
                        () => trashNewFile(change().path),
                        t("Moved {file} to the trash", { file: change().path }),
                      ));
                    }
                  }}
                >
                  {sides()!.before ? t("Discard changes") : t("Move to trash")}
                </Button>
              }
            >
              <Button
                variant="primary"
                size="sm"
                loading={props.busy}
                disabled={present.loading || !!present.error || restoresNothing()}
                onClick={() => restore(change())}
              >
                {t("Restore this version")}
              </Button>
            </Show>
          </>
        )}
      </Match>
    </Switch>
  );

  const restoresNothing = (): boolean => {
    const now = present()?.side;
    const version = offered()?.side;
    return looksSame(version ?? null, now ?? null) && !isLossy(version) && !isLossy(now);
  };

  return (
    <Dialog
      open={props.change !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={title()}
      description={description()}
      widthClass="w-[820px]"
      footer={
        <div ref={footer} class="flex items-center gap-2">
          {buttons()}
        </div>
      }
    >
      <Show when={failure()}>
        <div role="alert" class="mb-3 select-text text-sm text-[var(--color-err)]">
          {failure()}
        </div>
      </Show>
      <Show
        when={confirming() && props.change?.from === "commit"}
        fallback={
          <>
            <Show when={confirming() && sides()}>
              {(texts) => (
                <p role="alert" class="mb-3 text-sm leading-relaxed text-fg-1">
                  {texts().before
                    ? `${
                        isStaged()
                          ? t("This puts back the text you staged.")
                          : t("This puts back the text of the last commit.")
                      } ${keptNote(texts().after)}`
                    : isStaged()
                      ? t("Its deletion is staged already. You can get it back from the trash of your system.")
                      : t("No commit has this file. You can get it back from the trash of your system.")}
                </p>
              )}
            </Show>
            <Loaded of={diff}>
              {(texts) => (
                <Comparison
                  before={texts.before}
                  after={texts.after}
                  removedLabel={t("Removed")}
                  addedLabel={t("Added")}
                />
              )}
            </Loaded>
          </>
        }
      >
        <Loaded of={present}>
          {(now) => (
            <>
              <p role="alert" class="mb-3 text-sm leading-relaxed text-fg-1">
                {restoresNothing()
                  ? t("The file already has the text of this version.")
                  : now.side
                    ? `${t("This replaces the file with this version.")} ${keptNote(now.side)}`
                    : t("The project does not have this file now. This brings it back.")}
              </p>
              <Show
                when={now.side}
                fallback={
                  <Comparison
                    before={null}
                    after={offered()?.side ?? null}
                    removedLabel={t("Removed")}
                    addedLabel={t("Comes back")}
                  />
                }
              >
                <Comparison
                  before={offered()?.side ?? null}
                  after={now.side}
                  removedLabel={t("Only in this version")}
                  addedLabel={t("Only in your current text")}
                />
              </Show>
            </>
          )}
        </Loaded>
      </Show>
    </Dialog>
  );
};

/** What `of` loaded, or why there is nothing yet. */
const Loaded = <T,>(props: {
  of: { (): T | undefined; loading: boolean; error: unknown };
  children: (value: T) => JSX.Element;
}): JSX.Element => (
  <Show
    when={!props.of.error}
    fallback={
      <div role="alert" class="select-text text-sm text-[var(--color-err)]">
        {describeIpcError(props.of.error)}
      </div>
    }
  >
    <Show
      when={!props.of.loading && props.of()}
      fallback={<div class="text-sm text-fg-3">{t("Loading the comparison…")}</div>}
      keyed
    >
      {(value) => props.children(value)}
    </Show>
  </Show>
);

const Comparison: Component<{
  before: ipc.GitFileSide | null;
  after: ipc.GitFileSide | null;
  removedLabel: string;
  addedLabel: string;
}> = (props) => {
  const kinds = () => [props.before?.kind, props.after?.kind];
  // Characters that could not be read look alike, whatever they are.
  const unclear = () =>
    looksSame(props.before, props.after) && (isLossy(props.before) || isLossy(props.after));
  return (
    <Show
      when={isReadable(props.before) && isReadable(props.after) && !unclear()}
      fallback={
        <div class="glass-inset rounded-md px-3 py-6 text-center text-sm text-fg-2">
          {unclear()
            ? t("Both look the same here, but the file is not in UTF-8 and some of its characters cannot be compared.")
            : kinds().includes("other")
              ? t("This is a link or a folder of its own, so there is no text to compare.")
              : kinds().includes("binary")
                ? t("This is not a text file, so there is no text to compare.")
                : t("This file is larger than 2 MB, so it is not compared here.")}
        </div>
      }
    >
      <DiffView
        before={textOf(props.before)}
        after={textOf(props.after)}
        removedLabel={props.removedLabel}
        addedLabel={props.addedLabel}
      />
    </Show>
  );
};
