import type { EditorView } from "@codemirror/view";

/**
 * Take over what a long press has just selected. Android selects the word in the
 * page, asks for the menu, and only then tells the editor, so a menu made in
 * between would offer nothing to copy.
 */
export function adoptPageSelection(view: EditorView): void {
  const picked = view.root instanceof Document ? view.root.getSelection() : getSelection();
  if (!picked?.anchorNode || !picked.focusNode || picked.isCollapsed) return;
  if (!view.contentDOM.contains(picked.anchorNode) || !view.contentDOM.contains(picked.focusNode)) {
    return;
  }
  const anchor = view.posAtDOM(picked.anchorNode, picked.anchorOffset);
  const head = view.posAtDOM(picked.focusNode, picked.focusOffset);
  const { main } = view.state.selection;
  if (main.anchor !== anchor || main.head !== head) view.dispatch({ selection: { anchor, head } });
}
