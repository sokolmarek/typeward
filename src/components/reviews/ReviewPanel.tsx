import { Inbox } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createEffect, createMemo, createSignal } from "solid-js";

import { ReviewsReadOnlyNotice, ThreadList } from "./ThreadList";
import { shortcutOf } from "~/commands/registry";
import { t } from "~/i18n";
import { activeFile } from "~/stores/editor-store";
import {
  allThreads,
  clearFocusedThread,
  focusedThreadId,
  reviewsReadOnly,
  setShowResolved,
  showResolved,
} from "~/stores/review-store";
import { formatShortcutForDisplay } from "~/lib/shortcuts";

const howToStartReview = (): string => {
  const shortcut = shortcutOf("review.addComment");
  return shortcut
    ? t("Select text and press {keys} to start a review thread.", {
        keys: formatShortcutForDisplay(shortcut),
      })
    : t("Select text and run {command} to start a review thread.", {
        command: t("Add review comment"),
      });
};

type ReviewScope = "file" | "all";

export const ReviewPanel: Component = () => {
  const [scope, setScope] = createSignal<ReviewScope>("file");
  const [expandedId, setExpandedId] = createSignal<string | null>(null);

  const file = activeFile;

  const threads = createMemo(() => {
    // TODO-kind threads live in the TODO panel now; this panel is comments only.
    const all = allThreads().filter((t) => (t.kind ?? "comment") !== "todo");
    const show = showResolved();
    let filtered =
      scope() === "file" && file()
        ? all.filter((t) => t.fileRelPath === file()!.relPath)
        : all;
    if (!show) {
      filtered = filtered.filter((t) => t.status === "open");
    }
    return filtered;
  });

  const toggleExpanded = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  let listRef: HTMLDivElement | undefined;
  // Gutter-click / palette targeting: make the thread visible (widen scope,
  // reveal resolved), expand it, and scroll it into view.
  createEffect(() => {
    const id = focusedThreadId();
    if (!id) return;
    const thread = allThreads().find((t) => t.id === id);
    if (!thread) {
      clearFocusedThread();
      return;
    }
    // TODO-kind threads are owned by the TodoPanel; leave the id for it.
    if ((thread.kind ?? "comment") === "todo") return;
    if (thread.fileRelPath !== file()?.relPath) setScope("all");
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
      <div class="flex flex-shrink-0 items-center justify-between border-b border-glass-stroke px-3 py-2">
        <div
          role="group"
          aria-label={t("Which comments to show")}
          class="flex items-center gap-1 rounded-md p-0.5"
          style={{ background: "var(--color-control-fill)" }}
        >
          <ScopeButton label={t("This file")} active={scope() === "file"} onSelect={() => setScope("file")} />
          <ScopeButton label={t("All files")} active={scope() === "all"} onSelect={() => setScope("all")} />
        </div>
        <label class="-m-1.5 flex items-center gap-1.5 p-1.5 text-[10px] text-fg-3 select-none">
          <input
            type="checkbox"
            checked={showResolved()}
            onChange={(e) => setShowResolved(e.currentTarget.checked)}
            class="h-3 w-3 rounded accent-[var(--color-accent-1)]"
          />
          {t("Resolved")}
        </label>
      </div>

      <ReviewsReadOnlyNotice />

      <div ref={listRef} class="min-h-0 flex-1 overflow-auto scroll py-1.5">
        <Show
          when={threads().length > 0}
          fallback={
            // Without the file that holds them, nobody knows that there are none.
            <Show when={reviewsReadOnly() === null}>
              <div class="flex h-full flex-col items-center justify-center gap-2 px-6 py-10 text-center">
                <div
                  class="flex h-10 w-10 items-center justify-center rounded-full"
                  style={{ background: "var(--color-control-fill)" }}
                >
                  <Inbox size={20} />
                </div>
                <div class="text-base font-semibold text-fg-1">{t("No review threads")}</div>
                <div class="text-xs leading-relaxed text-fg-3">
                  {howToStartReview()}
                </div>
              </div>
            </Show>
          }
        >
          <ThreadList
            threads={threads()}
            expandedId={expandedId()}
            onToggle={toggleExpanded}
          />
        </Show>
      </div>
    </div>
  );
};

const ScopeButton: Component<{ label: string; active: boolean; onSelect: () => void }> = (
  props,
) => (
  <button
    type="button"
    aria-pressed={props.active}
    onClick={() => props.onSelect()}
    class={`-my-0.5 rounded px-2 py-1 text-xs font-medium ${props.active ? "text-fg-1" : "text-fg-3 hover:text-fg-2"}`}
    style={props.active ? { background: "var(--color-control-fill-hover)" } : {}}
  >
    {props.label}
  </button>
);
