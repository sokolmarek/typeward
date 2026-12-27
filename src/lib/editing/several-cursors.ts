import { selectSelectionMatches } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, rectangularSelection } from "@codemirror/view";

/**
 * More than one cursor: Alt+click adds one, Shift+Alt+drag selects a column.
 * Ctrl or Cmd with a click is taken, it goes to a definition.
 */
export const severalCursors = (): Extension => [
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of((event) => event.altKey && !event.shiftKey),
  rectangularSelection({
    eventFilter: (event) => event.altKey && event.shiftKey && event.button === 0,
  }),
];

/** Select every place the selected text is used, or the word at the cursor. */
export function selectAllOccurrences(view: EditorView): boolean {
  const { main } = view.state.selection;
  const range = main.empty ? view.state.wordAt(main.head) : main;
  if (!range) return false;
  view.dispatch({ selection: range });
  return selectSelectionMatches(view);
}
