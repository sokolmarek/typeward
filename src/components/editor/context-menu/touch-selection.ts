import type { EditorView } from "@codemirror/view";

/**
 * Select what a long press at `at` means. Android asks for the menu before it
 * has told the editor of the word it selected, or without selecting one at all,
 * and a menu made then would offer nothing to copy.
 */
export function selectForTouchMenu(view: EditorView, at: number | null): void {
  const { main } = view.state.selection;
  const picked = pageSelection(view);
  if (picked) {
    if (main.anchor !== picked.anchor || main.head !== picked.head) {
      view.dispatch({ selection: picked });
    }
    return;
  }
  if (at === null || (!main.empty && main.from <= at && at <= main.to)) return;
  const word = view.state.wordAt(at);
  if (word) view.dispatch({ selection: { anchor: word.from, head: word.to } });
}

function pageSelection(view: EditorView): { anchor: number; head: number } | null {
  const picked = view.root instanceof Document ? view.root.getSelection() : getSelection();
  if (!picked?.anchorNode || !picked.focusNode || picked.isCollapsed) return null;
  if (!view.contentDOM.contains(picked.anchorNode) || !view.contentDOM.contains(picked.focusNode)) {
    return null;
  }
  return {
    anchor: view.posAtDOM(picked.anchorNode, picked.anchorOffset),
    head: view.posAtDOM(picked.focusNode, picked.focusOffset),
  };
}
