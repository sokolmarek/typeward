import { ListX, SquareX, X as XIcon } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Index, Show, createEffect } from "solid-js";
import { closeTabs } from "~/commands/actions";
import {
  ContextMenu,
  ContextMenuItem,
  createContextMenuState,
} from "~/components/primitives/ContextMenu";
import { inBackground } from "~/lib/in-background";
import { anchoredMenuEvent } from "~/lib/menu-position";
import {
  activeIndex,
  closeFile,
  openFiles,
  setActiveIndex,
} from "~/stores/editor-store";
import { focusMode, setTabActionIntent, tabActionIntent } from "~/stores/ui-store";
import { touchAffordances } from "~/stores/viewport-store";

/**
 * The open files, and everything that closes one or goes to another. It stays
 * mounted in focus mode, where only the strip itself is hidden, because the tab
 * commands are answered here.
 */
export const TabStrip: Component<{
  /** Rendered before the tabs in the strip row (the two-pane tier's files
   *  toggle: a floating overlay would sit on top of the first tab). */
  leading?: JSX.Element;
}> = (props) => {
  // Tap-target bumps key on pointer coarseness, not viewport width — a
  // narrow mouse-driven window keeps desktop sizes, a landscape tablet gets
  // the 44px targets.
  const tabHeight = () => (touchAffordances() ? "h-12" : "h-9");
  const tabRowHeight = () => (touchAffordances() ? "h-11" : "h-7");

  // Closing a dirty buffer silently discards it (the autosave snapshot only
  // resurfaces on the next project open), so any close that drops unsaved work
  // funnels through one confirm. Falls back to window.confirm when the Tauri
  // dialog plugin isn't reachable (dev/webview edge cases).
  const confirmDiscard = async (message: string): Promise<boolean> => {
    try {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      return await ask(message, {
        title: "Unsaved changes",
        kind: "warning",
        okLabel: "Discard changes",
        cancelLabel: "Keep open",
      });
    } catch {
      return window.confirm(message);
    }
  };

  const requestCloseFile = (index: number) => {
    const f = openFiles()[index];
    return closeTabs(
      f ? [f] : [],
      `"${f?.relPath}" has unsaved changes. Close it and discard them?`,
      confirmDiscard,
    );
  };

  const tabMenu = createContextMenuState<number>();

  const closeOtherTabs = (keepIndex: number) =>
    closeTabs(
      openFiles().filter((_, i) => i !== keepIndex),
      "Some of the other tabs have unsaved changes. Close them and discard?",
      confirmDiscard,
    );

  // Walks from the highest index down so each closeFile() can't reindex a tab
  // we're about to close.
  const closeSavedTabs = () => {
    const files = openFiles();
    for (let i = files.length - 1; i >= 0; i--) {
      if (!files[i].dirty) closeFile(i);
    }
  };

  // editor.closeTab / nextTab / prevTab (palette, Mod+W, Ctrl+Tab, macOS File
  // menu) arrive as one-shot intents so close funnels through the same
  // dirty-confirm as the tab strip's own close buttons. Any intent raised
  // while no CenterPane was mounted (preview-only layout, tablet pane
  // switched away) is dropped at mount — honoring it minutes later would
  // close a tab the user no longer means.
  setTabActionIntent(null);
  createEffect(() => {
    const intent = tabActionIntent();
    if (!intent) return;
    setTabActionIntent(null);
    const count = openFiles().length;
    if (count === 0) return;
    if (intent.action === "close") {
      inBackground(requestCloseFile(activeIndex()));
    } else if (intent.action === "closeOthers") {
      inBackground(closeOtherTabs(activeIndex()));
    } else if (intent.action === "closeSaved") {
      closeSavedTabs();
    } else {
      const delta = intent.action === "next" ? 1 : -1;
      setActiveIndex((activeIndex() + delta + count) % count);
    }
  });

  return (
    <>
      {/* File tabs strip — hidden in focus mode along with the toolbar. */}
      <Show when={!focusMode()}>
      <div class={`flex ${tabHeight()} flex-shrink-0 items-center border-b border-glass-stroke`}>
      <Show when={props.leading}>
        {/* Leading slot sits OUTSIDE the tablist (a non-tab inside role=
            tablist would break the pattern) but inside the strip row so it
            occupies real layout space instead of overlaying the first tab. */}
        <div class="flex flex-shrink-0 items-center border-r border-glass-stroke px-1.5">
          {props.leading}
        </div>
      </Show>
      <div
        role="tablist"
        aria-label="Open files"
        onKeyDown={(e) => {
          // APG tabs pattern: arrows move + activate within the roving
          // tabindex; without this, inactive tabs are keyboard-unreachable.
          const count = openFiles().length;
          if (count === 0) return;
          let next: number;
          if (e.key === "ArrowLeft") next = (activeIndex() - 1 + count) % count;
          else if (e.key === "ArrowRight") next = (activeIndex() + 1) % count;
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = count - 1;
          else return;
          e.preventDefault();
          setActiveIndex(next);
          const tabs =
            e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]');
          tabs[next]?.focus();
        }}
        // A mouse wheel only turns up and down.
        onWheel={(e) => {
          if (e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
        }}
        class="tab-strip flex h-full min-w-0 flex-1 items-center gap-0.5 pl-2"
      >
        <Show
          when={openFiles().length > 0}
          fallback={
            <span class="px-2 text-sm text-fg-3">No file open</span>
          }
        >
          <Index each={openFiles()}>
            {(f, i) => {
              const active = () => activeIndex() === i;
              let tab: HTMLDivElement | undefined;
              createEffect(() => {
                if (active()) tab?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
              });
              return (
                <div
                  ref={tab}
                  role="tab"
                  aria-selected={active()}
                  // The dirty marker is a color-only dot — the accname must
                  // carry the unsaved state for screen readers (WCAG 1.4.1).
                  aria-label={
                    f().dirty ? `${f().relPath}, unsaved changes` : f().relPath
                  }
                  tabIndex={active() ? 0 : -1}
                  onClick={() => setActiveIndex(i)}
                  onContextMenu={(e) => tabMenu.openAt(anchoredMenuEvent(e), i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setActiveIndex(i);
                    }
                  }}
                  class={`lift flex ${tabRowHeight()} flex-shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium ${
                    active() ? "text-fg-1" : "text-fg-2 hover:bg-[var(--color-control-fill)]"
                  }`}
                  style={
                    active()
                      ? {
                          background: "var(--color-control-fill)",
                          border: "1px solid color-mix(in srgb, var(--color-accent-1) 25%, transparent)",
                        }
                      : undefined
                  }
                >
                  <span class="mono max-w-[220px] truncate" title={f().relPath}>
                    {f().relPath}
                  </span>
                  <Show when={f().dirty}>
                    <span
                      class="h-1.5 w-1.5 rounded-full"
                      style={{ background: "var(--color-accent-1)" }}
                    />
                  </Show>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      inBackground(requestCloseFile(i));
                    }}
                    class={`-mr-1 flex items-center justify-center rounded opacity-60 hover:bg-[var(--color-control-fill-hover)] hover:opacity-100 ${
                      touchAffordances() ? "h-11 w-11" : "h-6 w-6"
                    }`}
                    aria-label={`Close ${f().relPath}`}
                  >
                    <XIcon size={touchAffordances() ? 16 : 12} />
                  </button>
                </div>
              );
            }}
          </Index>
        </Show>
        {/* Save + Compile buttons were removed 2026-05-15. Save is on Mod+S;
            Compile is the PDF panel's Recompile button. */}
      </div>
      </div>
      </Show>

      <Show when={tabMenu.menu()}>
        {(m) => (
          <ContextMenu x={m().x} y={m().y} onClose={tabMenu.close} widthPx={200}>
            <ContextMenuItem
              icon={XIcon}
              label="Close"
              onClick={() => {
                tabMenu.close();
                inBackground(requestCloseFile(m().payload));
              }}
            />
            <ContextMenuItem
              icon={SquareX}
              label="Close others"
              disabled={openFiles().length < 2}
              onClick={() => {
                tabMenu.close();
                inBackground(closeOtherTabs(m().payload));
              }}
            />
            <ContextMenuItem
              icon={ListX}
              label="Close saved"
              disabled={!openFiles().some((f) => !f.dirty)}
              onClick={() => {
                tabMenu.close();
                closeSavedTabs();
              }}
            />
          </ContextMenu>
        )}
      </Show>
    </>
  );
};
