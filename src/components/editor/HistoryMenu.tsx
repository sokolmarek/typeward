import { History } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createEffect, createSignal } from "solid-js";
import {
  requestHistoryPanel_,
  setRequestHistoryPanel,
} from "~/commands/palette-store";
import { shortcutOf } from "~/commands/registry";
import { HistoryPanel } from "~/components/editor/HistoryPanel";
import { IconButton } from "~/components/primitives/IconButton";
import { installDismiss } from "~/lib/dismiss";
import { isTauriMobile } from "~/lib/platform";
import { usePopoverFocus } from "~/lib/popover-focus";
import { getActiveEditorView } from "~/stores/editor-view-store";

/**
 * Project-history popover in the editor top bar (moved out of the left sidebar
 * per user direction 2026-07-19). Hosts the existing HistoryPanel; the
 * `core.fileHistory` palette command and the editor context menu open it
 * through the same requestHistoryPanel intent as before.
 */
export const HistoryMenu: Component = () => {
  const [open, setOpen] = createSignal(false);
  // The comparison is a window outside of this popover, but it lives in it: a
  // press on its buttons would close both before the click arrives.
  const [comparing, setComparing] = createSignal(false);
  let rootRef: HTMLDivElement | undefined;
  let panelRef: HTMLDivElement | undefined;
  // The same goes for the restore dialog of the panel.
  installDismiss(() => rootRef, () => open() && !comparing(), () => setOpen(false), {
    ignoreSelector: "[role='dialog']",
  });
  usePopoverFocus(open, () => panelRef, (panel) => panel);

  createEffect(() => {
    if (!requestHistoryPanel_()) return;
    setOpen(true);
    setRequestHistoryPanel(false);
  });

  // The row the comparison was opened from is gone with the list, and the next
  // thing to look at is the text. On a tablet the focus would bring up the
  // keyboard unasked.
  const showRestored = () => {
    setOpen(false);
    const next = isTauriMobile() ? null : getActiveEditorView();
    (next ?? rootRef?.querySelector("button"))?.focus();
  };

  return (
    <div ref={rootRef} class="relative">
      <IconButton
        label="Project history"
        shortcut={shortcutOf("core.fileHistory")}
        size="lg"
        touchTarget
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open()}
        style={{ color: "var(--color-fg-2)" }}
      >
        <History class="ui-icon-chrome" style={{ opacity: 0.85 }} />
      </IconButton>
      <Show when={open()}>
        <div
          ref={panelRef}
          tabindex={-1}
          role="group"
          aria-label="Project history"
          class="glass absolute right-0 top-full z-50 mt-1 flex w-[480px] max-w-[92vw] flex-col overflow-hidden rounded-xl outline-none"
          style={{
            background: "var(--color-popover-bg)",
            "max-height": "min(70vh, 560px)",
          }}
        >
          <div class="scroll min-h-0 flex-1 overflow-y-auto">
            <HistoryPanel onComparing={setComparing} onRestored={showRestored} />
          </div>
        </div>
      </Show>
    </div>
  );
};
