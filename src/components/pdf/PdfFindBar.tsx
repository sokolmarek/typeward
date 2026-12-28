import { CaseSensitive, ChevronDown, ChevronUp, X } from "lucide-solid";
import type { Component } from "solid-js";
import { createEffect, on, onMount } from "solid-js";
import type { PdfSearch } from "~/components/pdf/pdf-search";
import { IconButton } from "~/components/primitives/IconButton";
import { t } from "~/i18n";

export const PdfFindBar: Component<{
  search: PdfSearch;
  /** Whether the bar was just opened, rather than coming back with the pages. */
  takesFocus: () => boolean;
  /** Bumped when the find command is used again while the bar is open. */
  focusRequest: number;
  onClose: () => void;
}> = (props) => {
  let input: HTMLInputElement | undefined;
  const focusInput = () => {
    input?.focus();
    input?.select();
  };
  // After the frame: opened from the command palette, the bar mounts before
  // the palette has handed focus back.
  onMount(() => {
    if (props.takesFocus()) requestAnimationFrame(focusInput);
  });
  createEffect(on(() => props.focusRequest, focusInput, { defer: true }));

  const status = () => {
    const { search } = props;
    if (!search.query().trim()) return "";
    const count = search.count();
    if (count === 0) return search.scanning() ? t("Searching") : t("No results");
    return t("{position} of {count}", {
      position: search.position(),
      count: `${count}${search.scanning() ? "+" : ""}`,
    });
  };
  const none = () => {
    const { search } = props;
    return search.query().trim() !== "" && search.count() === 0 && !search.scanning();
  };

  return (
    <div
      role="search"
      aria-label={t("Find in PDF")}
      class="glass absolute right-3 top-2 z-30 flex max-w-[calc(100%-24px)] flex-wrap items-center justify-end gap-1 rounded-lg p-1 pl-2.5 shadow-lg @[24rem]:flex-nowrap"
      style={{ background: "var(--color-popover-bg)" }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }}
    >
      {/* A row of its own in a narrow pane, or the buttons leave it no room. */}
      <div class="flex min-w-0 flex-shrink basis-full items-center gap-1 @[24rem]:basis-auto">
        <input
          ref={input}
          type="text"
          value={props.search.query()}
          placeholder={t("Find in PDF")}
          aria-label={t("Find in PDF")}
          spellcheck={false}
          autocomplete="off"
          onInput={(e) => props.search.setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.isComposing) return;
            e.preventDefault();
            props.search.step(e.shiftKey ? -1 : 1);
          }}
          class="h-7 w-44 min-w-0 flex-shrink flex-grow bg-transparent text-sm text-fg-1 outline-none placeholder:text-fg-3"
        />
        <span
          role="status"
          class="mono flex-shrink-0 whitespace-nowrap px-1 text-xs tabular-nums"
          classList={{ "text-fg-3": !none() }}
          style={{ color: none() ? "var(--color-err)" : undefined }}
        >
          {status()}
        </span>
      </div>
      <IconButton
        label={t("Match case")}
        size="sm"
        touchTarget
        aria-pressed={props.search.matchCase()}
        onClick={() => props.search.setMatchCase(!props.search.matchCase())}
        style={
          props.search.matchCase()
            ? {
                color: "var(--color-fg-1)",
                background: "color-mix(in srgb, var(--color-accent-1) 24%, transparent)",
              }
            : undefined
        }
      >
        <CaseSensitive size={15} />
      </IconButton>
      <IconButton
        label={t("Previous match")}
        shortcut="Shift+Enter"
        size="sm"
        touchTarget
        disabled={props.search.count() === 0}
        onClick={() => props.search.step(-1)}
      >
        <ChevronUp size={13} />
      </IconButton>
      <IconButton
        label={t("Next match")}
        shortcut="Enter"
        size="sm"
        touchTarget
        disabled={props.search.count() === 0}
        onClick={() => props.search.step(1)}
      >
        <ChevronDown size={13} />
      </IconButton>
      <IconButton label={t("Close")} shortcut="Escape" size="sm" touchTarget onClick={props.onClose}>
        <X size={13} />
      </IconButton>
    </div>
  );
};
