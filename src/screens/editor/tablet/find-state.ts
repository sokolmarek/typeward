import type { EditorView } from "@codemirror/view";
import { createEffect, createSignal, on } from "solid-js";
import { closeFind, openFind } from "~/lib/editing/find";
import { openProjectSearch } from "~/stores/search-store";
import { activeFile } from "~/stores/editor-store";
import { findIsOpen, getActiveEditorView } from "~/stores/editor-view-store";
import { pdfControls } from "~/stores/pdf-controls-store";
import { editorLayout, previewMode, setPreviewMode, showLayout } from "~/stores/ui-store";
import { softKeyboardOpen } from "~/stores/viewport-store";
import { visualEditing } from "~/stores/visual-store";

/** Where the find bar looks. It has no state of its own: the editor and the PDF
 *  know themselves whether they are being searched, whoever started it. */
export type Scope = "file" | "pdf";

export const finding = (): Scope | null =>
  pdfControls()?.search.active() ? "pdf" : findIsOpen() ? "file" : null;

/** What the Find button looks through first. */
export const firstScope = (): Scope =>
  editorLayout() === "preview" || !activeFile() ? "pdf" : "file";

/** Whether the second row is open, and whether the bar has no room for more than
 *  the next match. That row then has the rest, for the PDF too. */
const [replacing, setReplacing] = createSignal(false);
const [findIsNarrow, setFindIsNarrow] = createSignal(false);
export { findIsNarrow, replacing, setFindIsNarrow, setReplacing };

/** Not in visual editing: "50 %" would become a comment there that nobody sees. */
export const canReplace = (): boolean => {
  const file = activeFile();
  return finding() === "file" && file !== null && !visualEditing(file.relPath);
};

export const secondRow = (): boolean =>
  replacing() && (canReplace() || (findIsNarrow() && finding() !== null));

export const canFind = (scope: Scope): boolean =>
  scope === "pdf" ? (pdfControls()?.pages() ?? 0) > 0 : activeFile() !== null;

export function startFind(scope: Scope, text?: string): void {
  if (scope === "pdf") {
    const pdf = pdfControls();
    if (text) pdf?.search.open(text);
    else pdf?.openSearch();
    return;
  }
  const view = getActiveEditorView();
  if (view) openFind(view, text);
}

export function stopFind(): void {
  const writing = softKeyboardOpen();
  if (pdfControls()?.search.active()) pdfControls()!.closeSearch();
  const view = getActiveEditorView();
  if (findIsOpen() && view) {
    closeFind(view);
    if (writing) view.focus();
  }
}

export function findInProject(text: string): void {
  stopFind();
  (document.activeElement as HTMLElement | null)?.blur();
  openProjectSearch(text || undefined);
}

let searched: EditorView | null = null;

/** One search at a time, and what is searched is on screen. */
export function followFind(): void {
  // Every file remembers that it was searched. Coming back to it would open the
  // bar again, and the keyboard with it.
  createEffect(
    on(
      () => activeFile()?.path,
      () => {
        if (searched?.dom.isConnected) closeFind(searched);
        searched = null;
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => pdfControls()?.search.active() ?? false,
      (active) => {
        if (!active) return;
        const view = getActiveEditorView();
        if (findIsOpen() && view) closeFind(view);
        if (editorLayout() === "editor") showLayout("split");
        if (previewMode() === "ai") setPreviewMode("pdf");
      },
    ),
  );
  createEffect(
    on(findIsOpen, (open) => {
      if (!open) {
        setReplacing(false);
        return;
      }
      searched = getActiveEditorView();
      if (pdfControls()?.search.active()) pdfControls()!.search.close();
      if (editorLayout() === "preview") showLayout("split");
    }),
  );
}
