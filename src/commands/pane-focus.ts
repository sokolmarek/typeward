import { paletteOpen_ } from "~/commands/palette-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { focusMode } from "~/stores/ui-store";
import {
  onePaneAtATime,
  setActivePane,
  setFilesDrawerOpen,
  setLogsSheetOpen,
  sidebarIsDrawer,
} from "~/stores/viewport-store";

/** The parts of the editor screen, in the order they are gone through. Each has
 *  its name in `data-pane` on its outermost element. */
const PANES = ["sidebar", "editor", "preview", "logs"] as const;
export type PaneName = (typeof PANES)[number];

/** A pane that is mounted but not on screen has `data-pane-hidden` around it. */
const paneElement = (name: PaneName): HTMLElement | null => {
  const pane = document.querySelector<HTMLElement>(`[data-pane="${name}"]`);
  return pane?.closest("[data-pane-hidden]") ? null : pane;
};

/** What takes the keyboard in each pane, in order of preference. */
const ENTRY: Record<PaneName, string[]> = {
  sidebar: ['[role="treeitem"][tabindex="0"]', '[role="tab"][aria-selected="true"]'],
  // Without an editor, for a picture or before a file is open.
  editor: ['[role="tab"][aria-selected="true"]', "button"],
  preview: ['[role="region"][tabindex="0"]', "textarea", "button"],
  logs: ['[role="tab"][tabindex="0"]'],
};

const shown = (el: HTMLElement): boolean => el.getClientRects().length > 0;

/** Put the keyboard focus into a pane, after bringing it on screen. */
export function focusPane(name: PaneName): void {
  if (sidebarIsDrawer()) setFilesDrawerOpen(name === "sidebar");
  else if (onePaneAtATime() && name !== "logs") {
    setLogsSheetOpen(false);
    setActivePane(name);
  }
  const pane = paneElement(name);
  if (!pane) return;
  if (name === "editor") {
    const view = getActiveEditorView();
    if (view && shown(view.dom)) {
      view.focus();
      return;
    }
  }
  for (const selector of ENTRY[name]) {
    const target = [...pane.querySelectorAll<HTMLElement>(selector)].find(shown);
    if (target) {
      target.focus();
      return;
    }
  }
}

/** Whether a window over the editor has the keyboard to itself. */
const dialogOpen = (): boolean =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].some(
    (dialog) => !dialog.inert && !dialog.querySelector("[data-pane]"),
  );

/** The panes that can be gone to. In a narrow window some are not on screen: all
 *  but one of them, or the sidebar, which is in a drawer. */
const reachable = (): PaneName[] => {
  return PANES.filter((name) => {
    if (paneElement(name)) return true;
    if (name === "sidebar") return (sidebarIsDrawer() || onePaneAtATime()) && !focusMode();
    return onePaneAtATime() && name !== "logs";
  });
};

export const canCyclePanes = (): boolean =>
  // The command palette is gone by the time a command runs that it offers.
  (paletteOpen_() || !dialogOpen()) && reachable().length > 1;

/** Go to the pane after the one with the focus, or before it, round the end. */
export function cyclePaneFocus(direction: 1 | -1): void {
  if (dialogOpen()) return;
  const panes = reachable();
  const current = document.activeElement?.closest<HTMLElement>("[data-pane]")?.dataset.pane;
  const at = panes.indexOf(current as PaneName);
  // From the top bar, or from nowhere, the text comes first.
  if (at < 0) focusPane(panes.includes("editor") ? "editor" : panes[0]);
  else focusPane(panes[(at + direction + panes.length) % panes.length]);
}
