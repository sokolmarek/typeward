import { ExternalLink } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createEffect, createSignal, onMount } from "solid-js";
import type { FollowableLink, OutlineEntry } from "~/components/pdf/page-links";
import { t } from "~/i18n";

/**
 * The bookmarks of the PDF. Beside the pages when there is room, over them in
 * a narrow pane, where choosing an entry also closes it.
 */
export const PdfOutlinePanel: Component<{
  entries: OutlineEntry[];
  /** Index of the entry the reader is in, -1 above the first. */
  current: number;
  /** Whether the panel was just opened, rather than coming back with the pages. */
  takesFocus: () => boolean;
  onFollow: (link: FollowableLink) => void;
  onClose: () => void;
}> = (props) => {
  let panel: HTMLElement | undefined;
  let list: HTMLUListElement | undefined;
  // One entry takes part in the tab order; the arrows move between them.
  const [cursor, setCursor] = createSignal<number | null>(null);
  const tabStop = () => cursor() ?? Math.max(0, props.current);

  const buttons = () => Array.from(list?.querySelectorAll<HTMLButtonElement>("button") ?? []);

  // Scrolled by hand: scrollIntoView would move the pages as well.
  const reveal = (el: HTMLElement) => {
    if (!panel) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < panel.scrollTop || bottom > panel.scrollTop + panel.clientHeight) {
      panel.scrollTop = top - panel.clientHeight / 3;
    }
  };

  // Follow the reader.
  createEffect(() => {
    const el = buttons()[props.current];
    if (el) reveal(el);
  });

  onMount(() => {
    if (props.takesFocus()) buttons()[tabStop()]?.focus({ preventScroll: true });
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }
    const all = buttons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined || at < 0) return;
    e.preventDefault();
    all[Math.min(all.length - 1, Math.max(0, to))]?.focus();
  };

  const follow = (link: FollowableLink) => {
    const over = panel !== undefined && getComputedStyle(panel).position === "absolute";
    props.onFollow(link);
    if (over) props.onClose();
  };

  return (
    <nav
      ref={panel}
      aria-label={t("PDF outline")}
      class="scroll absolute inset-y-0 left-0 z-20 w-[min(260px,80%)] flex-shrink-0 overflow-y-auto border-r border-glass-stroke py-2 @[40rem]:relative @[40rem]:w-[240px]"
      style={{ background: "var(--color-popover-bg)" }}
      onKeyDown={onKeyDown}
    >
      <ul ref={list}>
        <For each={props.entries}>
          {(entry, i) => {
            const isCurrent = () => props.current === i();
            const title = () => entry.title || t("Untitled##a heading without a text");
            return (
              <li>
                <button
                  type="button"
                  aria-current={isCurrent() ? "location" : undefined}
                  aria-disabled={!entry.link}
                  tabindex={tabStop() === i() ? 0 : -1}
                  onFocus={() => setCursor(i())}
                  onBlur={() => setCursor(null)}
                  onClick={() => entry.link && follow(entry.link)}
                  title={title()}
                  class="flex min-h-7 w-full items-center gap-1.5 border-l-2 py-1 pr-3 text-left text-sm focus-visible:-outline-offset-2"
                  classList={{
                    "hover:bg-[var(--color-control-fill)]": !!entry.link,
                    "cursor-default": !entry.link,
                    "text-fg-1": isCurrent() || entry.level === 0,
                    "font-medium": isCurrent(),
                    "text-fg-2": !isCurrent() && entry.level > 0,
                  }}
                  style={{
                    "padding-left": `${10 + Math.min(entry.level, 6) * 14}px`,
                    "border-left-color": isCurrent() ? "var(--color-accent-1)" : "transparent",
                    background: isCurrent()
                      ? "color-mix(in srgb, var(--color-accent-1) 14%, transparent)"
                      : undefined,
                  }}
                >
                  <span class="min-w-0 truncate">{title()}</span>
                  <Show when={entry.link && "url" in entry.link}>
                    <ExternalLink size={11} class="flex-shrink-0 opacity-60" aria-hidden="true" />
                  </Show>
                </button>
              </li>
            );
          }}
        </For>
      </ul>
    </nav>
  );
};
