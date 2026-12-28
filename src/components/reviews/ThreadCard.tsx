import { AlertTriangle, Check, ChevronDown, ChevronUp, Crosshair, MessageCircle, RotateCcw, Trash2 } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createUniqueId } from "solid-js";
import { t, tn } from "~/i18n";
import type { CommentThread } from "~/lib/reviews/types";
import { authorLabel } from "~/lib/reviews/identity";
import { formatShortcutForDisplay } from "~/lib/shortcuts";
import { absoluteStamp, relativeTime } from "~/lib/time";
import { replyDraft, setReplyDraft } from "~/stores/review-store";

export interface ThreadCardProps {
  thread: CommentThread;
  expanded: boolean;
  orphaned: boolean;
  /** Comments cannot be saved right now, so nothing here may change them. */
  readOnly: boolean;
  lineNumber: number | null;
  onToggle: () => void;
  onClickAnchor: () => void;
  onReply: (body: string) => void;
  onResolve: () => void;
  onReopen: () => void;
  onDelete: () => void;
  onReanchor: () => void;
}

const ACTION =
  "flex items-center gap-1 rounded-md px-2 py-1 text-xs enabled:hover:text-fg-1 disabled:opacity-[var(--ui-disabled-opacity)]";

export const ThreadCard: Component<ThreadCardProps> = (props) => {
  const detailsId = createUniqueId();
  const draft = () => replyDraft(props.thread.id);

  const rootComment = () => props.thread.comments[0];
  const replies = () => props.thread.comments.slice(1);
  const isResolved = () => props.thread.status === "resolved";

  const handleReply = () => {
    const text = draft().trim();
    if (!text || props.readOnly) return;
    props.onReply(text);
    setReplyDraft(props.thread.id, "");
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      // The same keys compile when they reach the window.
      e.stopPropagation();
      handleReply();
    }
  };

  return (
    <article
      class="border-l-2 rounded-lg mx-2 mb-1.5"
      style={{
        "border-color": props.orphaned
          ? "var(--color-warn)"
          : isResolved()
            ? "var(--color-fg-3)"
            : "var(--color-accent-1)",
        background: "var(--color-control-fill)",
      }}
    >
      {/* A click anywhere on the comment opens it, as a larger target for the
          pointer. The button at the end is the control. */}
      <div
        onClick={props.onToggle}
        class="flex w-full items-start gap-2 px-2.5 py-2 text-left hover:bg-[var(--color-control-fill)]"
      >
        <div class="min-w-0 flex-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              props.onClickAnchor();
            }}
            class="mono -my-1 block max-w-full truncate py-1 text-xs text-fg-2 hover:text-[var(--color-accent-1)]"
            title={t("Show this text in the editor")}
          >
            {props.orphaned
              ? t("(anchor lost) {text}", { text: props.thread.anchorText })
              : t('"{text}"', { text: props.thread.anchorText })}
          </button>

          <div class="mt-0.5 text-[10px] text-fg-3">
            {props.thread.fileRelPath}
            <Show when={props.lineNumber !== null}>:{props.lineNumber}</Show>
          </div>

          <div class="mt-1 text-sm text-fg-2">
            <span class="font-medium text-fg-1">
              {authorLabel(rootComment()?.authorId, rootComment()?.author ?? "")}
            </span>
            <CommentTime iso={rootComment()?.createdAt} />
          </div>
          <div class="mt-0.5 select-text text-sm text-fg-2 leading-relaxed">
            {rootComment()?.body}
          </div>

          <Show when={!props.expanded}>
            <div class="mt-1 flex items-center gap-2 text-[10px] text-fg-3">
              <Show when={replies().length > 0}>
                <span class="flex items-center gap-0.5">
                  <MessageCircle size={10} />
                  {tn(replies().length, "{n} reply", "{n} replies")}
                </span>
              </Show>
              <Show when={props.orphaned}>
                <span class="flex items-center gap-0.5 text-[var(--color-warn)]">
                  <AlertTriangle size={10} />
                  {t("orphaned")}
                </span>
              </Show>
            </div>
          </Show>
        </div>

        <button
          type="button"
          aria-expanded={props.expanded}
          aria-controls={props.expanded ? detailsId : undefined}
          aria-label={t('Replies and actions for "{text}"', { text: props.thread.anchorText })}
          onClick={(e) => {
            e.stopPropagation();
            props.onToggle();
          }}
          class="-m-1 flex-shrink-0 rounded p-1.5 text-fg-3 hover:text-fg-1"
        >
          <Show when={props.expanded} fallback={<ChevronDown size={12} />}>
            <ChevronUp size={12} />
          </Show>
        </button>
      </div>

      <Show when={props.expanded}>
        <div id={detailsId} class="border-t border-glass-stroke px-2.5 pb-2.5">
          <Show when={replies().length > 0}>
            <div class="mt-2 space-y-2">
              <For each={replies()}>
                {(reply) => (
                  <div class="rounded-md px-2 py-1.5" style={{ background: "var(--color-glass-soft-fill)" }}>
                    <div class="text-xs">
                      <span class="font-medium text-fg-1">
                        {authorLabel(reply.authorId, reply.author)}
                      </span>
                      <CommentTime iso={reply.createdAt} />
                    </div>
                    <div class="mt-0.5 select-text text-sm text-fg-2 leading-relaxed">{reply.body}</div>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <div class="mt-2">
            <textarea
              value={draft()}
              onInput={(e) => setReplyDraft(props.thread.id, e.currentTarget.value)}
              onKeyDown={handleKeyDown}
              disabled={props.readOnly}
              aria-label={t("Reply##the field to write it in")}
              placeholder={t("Reply... ({keys} to send)", {
                keys: formatShortcutForDisplay("Mod+Enter"),
              })}
              class="w-full resize-none rounded-md border border-glass-stroke bg-transparent px-2 py-1.5 text-sm text-fg-1 placeholder:text-fg-2 focus:border-[var(--color-accent-1)] focus:outline-none disabled:opacity-[var(--ui-disabled-opacity)]"
              rows={2}
            />
            <div class="mt-1.5 flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleReply}
                disabled={!draft().trim() || props.readOnly}
                class="accent-grad rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-[var(--ui-disabled-opacity)]"
              >
                {t("Reply")}
              </button>

              <Show
                when={isResolved()}
                fallback={
                  <button
                    type="button"
                    onClick={props.onResolve}
                    disabled={props.readOnly}
                    class={`${ACTION} text-fg-3`}
                    style={{ background: "var(--color-control-fill)" }}
                  >
                    <Check size={10} /> {t("Resolve")}
                  </button>
                }
              >
                <button
                  type="button"
                  onClick={props.onReopen}
                  disabled={props.readOnly}
                  class={`${ACTION} text-fg-3`}
                  style={{ background: "var(--color-control-fill)" }}
                >
                  <RotateCcw size={10} /> {t("Reopen")}
                </button>
              </Show>

              <Show when={props.orphaned}>
                <button
                  type="button"
                  onClick={props.onReanchor}
                  disabled={props.readOnly}
                  title={t("Attach this to the text selected in the editor")}
                  class={`${ACTION} text-[var(--color-warn)]`}
                  style={{ background: "var(--color-control-fill)" }}
                >
                  <Crosshair size={10} /> {t("Re-anchor")}
                </button>
              </Show>

              <button
                type="button"
                onClick={props.onDelete}
                disabled={props.readOnly}
                aria-label={t("Delete thread")}
                title={t("Delete thread")}
                class="ml-auto flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-fg-3 enabled:hover:text-[var(--color-err)] disabled:opacity-[var(--ui-disabled-opacity)]"
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
        </div>
      </Show>
    </article>
  );
};

const CommentTime: Component<{ iso: string | undefined }> = (props) => (
  <Show when={Date.parse(props.iso ?? "")}>
    {(ms) => (
      <span class="text-fg-3" title={absoluteStamp(ms())}>
        {" · "}
        {relativeTime(ms())}
      </span>
    )}
  </Show>
);
