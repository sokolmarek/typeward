import type { Component, JSX } from "solid-js";
import { Index, Show, createEffect, createMemo, createSignal } from "solid-js";
import { rich, t } from "~/i18n";
import type * as ipc from "~/ipc";
import type { CommentThread } from "~/lib/reviews/types";
import { ReviewsReadOnlyNotice, ThreadList } from "~/components/reviews/ThreadList";
import { requestGotoSource } from "~/stores/editor-store";
import { scannedTodos } from "~/stores/todo-store";
import {
  allThreads,
  clearFocusedThread,
  focusedThreadId,
  reviewsReadOnly,
} from "~/stores/review-store";

const KIND_STYLE: Record<string, { label: string; color: string }> = {
  todo: { label: "TODO", color: "var(--color-warn)" },
  fixme: { label: "FIXME", color: "var(--color-err)" },
  note: { label: "NOTE", color: "var(--color-fg-3)" },
};

/**
 * Two sources: TODO-kind review threads (created from a selection in the editor
 * or the PDF) come first, then the markers found in the sources.
 */
export const TodoPanel: Component = () => {
  const [expandedId, setExpandedId] = createSignal<string | null>(null);
  const [showResolved, setShowResolved] = createSignal(false);

  const todoThreads = createMemo<CommentThread[]>(() =>
    allThreads().filter((t) => (t.kind ?? "comment") === "todo"),
  );

  const shownThreads = createMemo(() =>
    todoThreads().filter((t) => showResolved() || t.status === "open"),
  );

  const renderScan = (item: () => ipc.TodoItem): JSX.Element => {
    const style = () => KIND_STYLE[item().kind] ?? KIND_STYLE.note;
    return (
      <div class="px-2 py-0.5">
        <button
          type="button"
          onClick={() => requestGotoSource(item().file, item().line)}
          class="lift flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--color-control-fill)]"
        >
          <span
            class="mono mt-0.5 flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
            style={{
              color: style().color,
              background: "color-mix(in srgb, currentColor 14%, transparent)",
            }}
          >
            {style().label}
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm text-fg-1">
              {item().text || <span class="text-fg-3 italic">{t("(no text)")}</span>}
            </span>
            <span class="mono block truncate text-[10px] text-fg-3">
              {item().file}:{item().line}
            </span>
          </span>
        </button>
      </div>
    );
  };

  let listRef: HTMLDivElement | undefined;
  // A PDF-created TODO opens targeted: expand it and scroll it into view.
  createEffect(() => {
    const id = focusedThreadId();
    if (!id) return;
    const thread = todoThreads().find((t) => t.id === id);
    if (!thread) {
      clearFocusedThread();
      return;
    }
    if (thread.status === "resolved" && !showResolved()) setShowResolved(true);
    setExpandedId(id);
    requestAnimationFrame(() => {
      listRef
        ?.querySelector(`[data-thread-id="${id}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
    clearFocusedThread();
  });

  return (
    <div class="flex h-full flex-col">
      <ReviewsReadOnlyNotice />
      <Show
        when={todoThreads().length + scannedTodos().length > 0}
        fallback={
          // Without the file that holds them, nobody knows that there are none.
          <Show when={reviewsReadOnly() === null}>
            <div class="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
              <div class="text-base font-semibold text-fg-1">{t("No TODOs found")}</div>
              <div class="text-xs leading-relaxed text-fg-3">
                {rich(
                  "Markers like <a>% TODO</a>, <a>// FIXME</a>, and <a>NOTE</a> in your sources, plus TODOs you add from the editor or PDF, show up here.",
                  { a: (text) => <span class="mono">{text}</span> },
                )}
              </div>
            </div>
          </Show>
        }
      >
        <Show when={todoThreads().some((t) => t.status === "resolved")}>
          <div class="flex flex-shrink-0 items-center justify-end border-b border-glass-stroke px-3 py-1.5">
            <label class="-m-1.5 flex items-center gap-1.5 p-1.5 text-[10px] text-fg-3 select-none">
              <input
                type="checkbox"
                checked={showResolved()}
                onChange={(e) => setShowResolved(e.currentTarget.checked)}
                class="h-3 w-3 rounded accent-[var(--color-accent-1)]"
              />
              {t("Resolved##threads that are done")}
            </label>
          </div>
        </Show>
        <div ref={listRef} class="min-h-0 flex-1 overflow-auto scroll py-1.5">
          <ThreadList
            threads={shownThreads()}
            expandedId={expandedId()}
            onToggle={(id) => setExpandedId((prev) => (prev === id ? null : id))}
          />
          {/* By position: every scan returns new objects, and rebuilding the
              rows would take the focus out of the list after each save. */}
          <Index each={scannedTodos()}>{(item) => renderScan(item)}</Index>
          <Show when={shownThreads().length + scannedTodos().length === 0}>
            <div class="px-4 py-6 text-center text-xs text-fg-3">
              {t("Every TODO is resolved.")}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
};
