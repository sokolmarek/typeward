import type { EditorView } from "@codemirror/view";
import { createSignal, onCleanup } from "solid-js";
import { getActiveEditorView } from "~/stores/editor-view-store";
import {
  filesDrawerOpen,
  logsSheetOpen,
  setFilesDrawerOpen,
  setLogsSheetOpen,
} from "~/stores/viewport-store";
import type { Tools } from "./bar-face";

/** What can lie over the panes. Files and log have commands that open them in
 *  every layout, so their state is in viewport-store. */
export type Panel = "files" | "log" | "openFiles" | "more" | "page" | "history";

const [own, setOwn] = createSignal<Exclude<Panel, "files" | "log"> | null>(null);

export const openPanel = (): Panel | null =>
  filesDrawerOpen() ? "files" : logsSheetOpen() ? "log" : own();

/** One at a time. */
export function showPanel(panel: Panel | null): void {
  setFilesDrawerOpen(panel === "files");
  setLogsSheetOpen(panel === "log");
  setOwn(panel === "files" || panel === "log" ? null : panel);
}

export const togglePanel = (panel: Panel): void =>
  showPanel(openPanel() === panel ? null : panel);

export const edit = (change: (view: EditorView) => unknown): void => {
  const view = getActiveEditorView();
  if (view) change(view);
};

const layerIsOpen = (except?: Element): boolean =>
  [...document.querySelectorAll('[role="menu"], [role="dialog"], [role="alertdialog"]')].some(
    (el) => el !== except && el.getClientRects().length > 0,
  );

/** Whether a menu or a dialog lay over `self` when the current touch or Escape
 *  began. It closes before anything under it does, and some close before the
 *  listeners here run. By then nothing would be open any more. */
export function createCovered(self?: () => Element): () => boolean {
  let covered = false;
  const look = (e: Event) => {
    if (!(e instanceof KeyboardEvent) || e.key === "Escape") covered = layerIsOpen(self?.());
  };
  for (const type of ["keydown", "pointerdown"]) {
    window.addEventListener(type, look, true);
    onCleanup(() => window.removeEventListener(type, look, true));
  }
  return () => covered;
}

const [tools, setTools] = createSignal<Tools | null>(null);
export { setTools, tools };

/** The share of the height that the text has below the PDF, on an upright
 *  tablet. The one beside the PDF is `centerSplit`, as on a computer. */
export const DEFAULT_UPRIGHT_SHARE = 0.45;
const UPRIGHT_KEY = "typeward.uprightShare";
const readUpright = (): number => {
  try {
    const value = Number(localStorage.getItem(UPRIGHT_KEY));
    return value > 0 && value < 1 ? value : DEFAULT_UPRIGHT_SHARE;
  } catch {
    return DEFAULT_UPRIGHT_SHARE;
  }
};
const [uprightShare, setShare] = createSignal(readUpright());
export { uprightShare };
export function setUprightShare(share: number): void {
  setShare(share);
  try {
    localStorage.setItem(UPRIGHT_KEY, String(share));
  } catch {
    // It lasts until the app is closed.
  }
}
