import type { Component } from "solid-js";
import { For, Show, createMemo } from "solid-js";

import { ThreadCard } from "./ThreadCard";
import { Button } from "~/components/primitives/Button";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { getCurrentRanges } from "~/lib/reviews/cm6";
import { localAuthor } from "~/lib/reviews/identity";
import { lineLookup, toLF } from "~/lib/reviews/lines";
import { recoverThreads } from "~/lib/reviews/recovery";
import type { CommentThread } from "~/lib/reviews/types";
import { notifyInfo } from "~/lib/toast";
import { activeFile, requestGotoSource } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import {
  addReplyToThread,
  localShardPath,
  reanchorThreadById,
  removeThread,
  reopenThreadById,
  resolveThreadById,
  retryLoadThreads,
  reviewsReadOnly,
  type ReviewsReadOnly,
} from "~/stores/review-store";

/** Where a thread is in the file in front. */
interface Place {
  from: number;
  to: number;
  line: number;
  /** Its text is gone; this is where it used to be. */
  lost: boolean;
}

/**
 * The cards of the Review and TODO panels.
 *
 * They are keyed by thread id. Moving with the text and every merge replace the
 * thread objects, and a card keyed by object was built anew each time, which
 * took the focus out of a reply being typed.
 */
export const ThreadList: Component<{
  threads: CommentThread[];
  expandedId: string | null;
  onToggle: (id: string) => void;
}> = (props) => {
  const byId = createMemo(() => new Map(props.threads.map((t) => [t.id, t])));
  const ids = createMemo(() => [...byId().keys()]);

  // Threads of other files are absent: only their own text can say.
  const places = createMemo(() => {
    const out = new Map<string, Place>();
    const file = activeFile();
    if (!file) return out;
    // Offsets are LF-space; a buffer fresh off disk may still carry CRLF.
    const content = toLF(file.content);
    const lineAt = lineLookup(content);
    // The editor moves its marks with every keystroke. The store follows two
    // seconds later, and until then its offsets would look like a lost anchor.
    // An editor that has not taken over this text yet knows less, not more.
    const view = getActiveEditorView();
    const current = view?.state.doc.length === content.length ? view : null;
    const live = new Map(current ? getCurrentRanges(current).map((r) => [r.id, r]) : []);
    for (const r of recoverThreads(props.threads, content, file.relPath)) {
      const mark = live.get(r.thread.id);
      const from = mark?.from ?? r.fromOffset;
      out.set(r.thread.id, {
        from,
        to: mark?.to ?? r.toOffset,
        line: lineAt(from),
        lost: !mark && r.recoveryStatus === "orphaned",
      });
    }
    return out;
  });

  const jumpTo = (thread: CommentThread) => {
    const place = places().get(thread.id);
    const { from, to } = place ?? { from: thread.fromOffset, to: thread.toOffset };
    requestGotoSource(
      thread.fileRelPath,
      place?.line ?? 1,
      // Selecting what stands there now would claim that it is the right text.
      place?.lost ? undefined : { from, to },
    );
  };

  /** The line to show, unless it is only where a lost thread used to be. */
  const lineOf = (id: string): number | null => {
    const place = places().get(id);
    return place && !place.lost ? place.line : null;
  };

  const reanchor = (thread: CommentThread) => {
    const view = getActiveEditorView();
    const selected = view?.state.selection.main;
    if (!view || !selected || selected.empty || activeFile()?.relPath !== thread.fileRelPath) {
      notifyInfo(
        t("Select the new text first"),
        t("Select the text in {file} that this belongs to, then use {button} again.", {
          file: thread.fileRelPath,
          button: t("Re-anchor"),
        }),
      );
      return;
    }
    const { from, to } = selected;
    reanchorThreadById(thread.id, from, to, view.state.doc.sliceString(from, to));
  };

  const remove = (thread: CommentThread) => {
    const undo = removeThread(thread.id);
    notifyInfo(thread.kind === "todo" ? t("TODO deleted") : t("Comment deleted"), undefined, {
      label: t("Undo"),
      run: undo,
    });
  };

  return (
    <For each={ids()}>
      {(id) => (
        <Show when={byId().get(id)}>
          {(thread) => (
            <div data-thread-id={id}>
              <ThreadCard
                thread={thread()}
                expanded={props.expandedId === id}
                orphaned={places().get(id)?.lost ?? false}
                readOnly={reviewsReadOnly() !== null}
                lineNumber={lineOf(id)}
                onToggle={() => props.onToggle(id)}
                onClickAnchor={() => jumpTo(thread())}
                onReply={(body) => addReplyToThread(id, localAuthor(), body)}
                onResolve={() => resolveThreadById(id)}
                onReopen={() => reopenThreadById(id)}
                onDelete={() => remove(thread())}
                onReanchor={() => reanchor(thread())}
              />
            </div>
          )}
        </Show>
      )}
    </For>
  );
};

const WHY_READ_ONLY: Record<ReviewsReadOnly, () => string> = {
  unreadable: () =>
    t(
      "The file that holds your comments could not be read, so nothing you add can be saved. Another program, such as a sync client, may be using it.",
    ),
  damaged: () =>
    t(
      "The file that holds your comments is damaged, so nothing you add can be saved. Typeward leaves it as it is, so that it can be repaired: {file}",
      { file: localShardPath() },
    ),
  "no-identity": () =>
    t("Your settings have not loaded yet, so comments cannot be signed or saved."),
};

/** Says why comments cannot be saved. Renders nothing while they can. */
export const ReviewsReadOnlyNotice: Component = () => (
  <Show when={reviewsReadOnly()}>
    {(reason) => (
      <div
        role="alert"
        class="mx-2 mt-2 flex-shrink-0 rounded-md border px-2.5 py-2 text-xs leading-relaxed text-fg-2"
        style={{
          "border-color": "color-mix(in srgb, var(--color-warn) 45%, transparent)",
          background: "color-mix(in srgb, var(--color-warn) 10%, transparent)",
        }}
      >
        <div class="font-medium text-fg-1">{t("Comments are read-only")}</div>
        <div class="mt-0.5 select-text break-words">{WHY_READ_ONLY[reason()]()}</div>
        {/* Settings that load later start this over by themselves. */}
        <Show when={reason() !== "no-identity"}>
          <Button size="sm" class="mt-1.5" onClick={() => inBackground(retryLoadThreads())}>
            {t("Try again")}
          </Button>
        </Show>
      </div>
    )}
  </Show>
);
