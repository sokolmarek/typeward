import type { Component } from "solid-js";
import { Show, createEffect, onCleanup } from "solid-js";
import { EditorSidebar, type LeftTab } from "~/components/editor/EditorSidebar";
import { LogsDrawer } from "~/components/editor/LogsDrawer";
import { t } from "~/i18n";
import { logsSheetOpen, setLogsSheetOpen } from "~/stores/viewport-store";

/** Opaque, unlike a menu: these are large, and lie over text and over the page
 *  of the preview, which would show through behind small print. */
const SHEET_BG =
  "linear-gradient(var(--color-popover-bg), var(--color-popover-bg)), var(--color-bg-base)";

// =================================================================
// FilesDrawer — left overlay variant of the docked sidebar for the
// two-pane tier (same modal shape as LogsSheet below)
// =================================================================

export const FilesDrawer: Component<{
  open: boolean;
  onClose: () => void;
  leftTab: LeftTab;
  setLeftTab: (t: LeftTab) => void;
  outlineCollapsed: boolean;
  setOutlineCollapsed: (fn: (v: boolean) => boolean) => void;
  onSelectFile: (relPath: string) => Promise<boolean>;
}> = (props) => {
  let drawerRef: HTMLDivElement | undefined;
  // Escape closes the drawer for keyboard users.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && props.open) {
      e.stopPropagation();
      props.onClose();
    }
  };
  document.addEventListener("keydown", onKeyDown);
  onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  // Modal focus contract copied from LogsSheet: focus the first sidebar tab
  // on open; on close, hand focus back to the floating toggle (looked up by
  // its aria-label; the drawer and the toggle live in different components) —
  // but only when focus is loose, so an outside tap that focused something
  // else keeps its target.
  let wasOpen = false;
  createEffect(() => {
    if (!props.open) {
      if (wasOpen) {
        const active = document.activeElement;
        const focusIsLoose =
          active === document.body ||
          active === null ||
          (drawerRef instanceof HTMLElement && drawerRef.contains(active));
        if (focusIsLoose) {
          // Stable hook rather than the accessible name (same rationale as
          // the logs toggle).
          document
            .querySelector<HTMLElement>("[data-files-toggle]")
            ?.focus();
        }
      }
      wasOpen = false;
      return;
    }
    wasOpen = true;
    requestAnimationFrame(() => {
      // A search in the project has put it in the search field already, and a
      // command that asks for a file name has it in a dialog above the drawer.
      if (document.activeElement?.closest('[role="dialog"]')) return;
      drawerRef?.querySelector<HTMLElement>('[role="tab"]')?.focus();
    });
  });
  return (
    <Show when={props.open}>
      {/* Backdrop dims the panes behind the drawer; tapping closes it. */}
      <button
        type="button"
        aria-label={t("Close project files")}
        onClick={() => props.onClose()}
        class="absolute inset-0 z-30 bg-[var(--color-overlay-scrim)] backdrop-blur-[1px]"
      />
      <div
        ref={drawerRef}
        class="absolute inset-y-2 left-2 z-40 flex w-[300px] max-w-[75vw] flex-col overflow-hidden rounded-xl"
        style={{ background: SHEET_BG }}
        role="dialog"
        aria-modal="true"
        aria-label={t("Project files")}
      >
        <EditorSidebar
          tab={props.leftTab}
          setTab={props.setLeftTab}
          outlineCollapsed={props.outlineCollapsed}
          setOutlineCollapsed={props.setOutlineCollapsed}
          onSelectFile={props.onSelectFile}
        />
      </div>
    </Show>
  );
};

// =================================================================
// LogsSheet — slide-up overlay variant of LogsDrawer for tablet mode
// =================================================================

export const LogsSheet: Component = () => {
  let sheetRef: HTMLDivElement | undefined;
  // Escape closes the sheet for keyboard-attached tablets.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && logsSheetOpen()) {
      e.stopPropagation();
      setLogsSheetOpen(false);
    }
  };
  document.addEventListener("keydown", onKeyDown);
  onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  // Modal focus contract (same shape as useListboxOpenFocus): move focus to
  // the first log tab once the sheet mounts — without this a keyboard user
  // stays "behind" the dialog. On close, hand focus back to the PaneSwitcher
  // logs toggle (looked up by its aria-label; the sheet and the toggle live
  // in different components) — but only when focus is loose (fell to <body>
  // with the unmount or is still inside the detached sheet), so an outside
  // tap that focused something else keeps its target.
  let wasOpen = false;
  createEffect(() => {
    if (!logsSheetOpen()) {
      if (wasOpen) {
        const active = document.activeElement;
        const focusIsLoose =
          active === document.body ||
          active === null ||
          (sheetRef instanceof HTMLElement && sheetRef.contains(active));
        if (focusIsLoose) {
          // Stable hook, not the aria-label: the label carries a dynamic
          // error count in exactly the compile-failed flow this serves.
          document
            .querySelector<HTMLElement>("[data-logs-toggle]")
            ?.focus();
        }
      }
      wasOpen = false;
      return;
    }
    wasOpen = true;
    requestAnimationFrame(() => {
      sheetRef?.querySelector<HTMLElement>('[role="tab"]')?.focus();
    });
  });
  return (
    <Show when={logsSheetOpen()}>
      {/* Backdrop dims the pane behind the sheet; tapping closes it. */}
      <button
        type="button"
        aria-label={t("Close logs")}
        onClick={() => setLogsSheetOpen(false)}
        class="absolute inset-0 z-30 bg-[var(--color-overlay-scrim)] backdrop-blur-[1px]"
      />
      <div
        ref={sheetRef}
        class="absolute inset-x-2 bottom-2 z-40 h-[55vh] overflow-hidden rounded-xl"
        style={{ background: SHEET_BG }}
        role="dialog"
        aria-modal="true"
        aria-label={t("Logs")}
      >
        <LogsDrawer onClose={() => setLogsSheetOpen(false)} />
      </div>
    </Show>
  );
};
