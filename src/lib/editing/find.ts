import {
  SearchQuery,
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  search,
  setSearchQuery,
} from "@codemirror/search";
import { type EditorState, EditorState as State, type Extension, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export interface Find {
  search: string;
  replace: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}

const literally = (query: Find): SearchQuery =>
  new SearchQuery({
    search: query.search,
    replace: query.replace,
    caseSensitive: query.caseSensitive,
    wholeWord: query.wholeWord,
    regexp: query.regexp,
    literal: true,
  });

/**
 * Find and replace that takes a backslash as it is. CodeMirror reads "\t", "\n"
 * and "\r" as a tab and as line breaks, and so never found \textbf, \newpage or
 * \ref. Its panel forgets the option with the first letter that is typed, which
 * is why every query is looked at again on its way in.
 */
export const findInText = (): Extension => [
  search({ literal: true }),
  State.transactionExtender.of((tr) => {
    let last: SearchQuery | undefined;
    for (const effect of tr.effects) if (effect.is(setSearchQuery)) last = effect.value;
    return last && !last.literal ? { effects: setSearchQuery.of(literally(last)) } : null;
  }),
];

export const currentFind = (state: EditorState): Find => getSearchQuery(state);

export function openFind(view: EditorView, text?: string): void {
  openSearchPanel(view);
  if (text) setFind(view, { ...currentFind(view.state), search: text });
}

/** The match stays on screen, with the cursor behind it. */
export function closeFind(view: EditorView): void {
  closeSearchPanel(view);
  view.dispatch({ selection: { anchor: view.state.selection.main.to } });
}

/**
 * Look for something else, and go to the first match from where the last one
 * was, so that typing on refines a search instead of moving through the file.
 */
export function setFind(view: EditorView, find: Find): void {
  const query = literally(find);
  view.dispatch({ effects: setSearchQuery.of(query) });
  if (!query.valid) return;
  const { from } = view.state.selection.main;
  const next = query.getCursor(view.state, from).next();
  const match = next.done ? query.getCursor(view.state).next() : next;
  if (match.done) return;
  view.dispatch({
    selection: { anchor: match.value.from, head: match.value.to },
    effects: EditorView.scrollIntoView(match.value.from, { y: "center" }),
    userEvent: "select.search",
  });
}

export interface Matches {
  count: number;
  /** 1-based, 0 when the selection is none of them. */
  position: number;
  /** There are more than were counted. */
  more: boolean;
}

/** Counting on would hold up typing in a long file and tell nobody anything. */
const MOST = 5000;
let counted: { doc: Text; key: string; starts: number[]; more: boolean } | null = null;

export function countMatches(state: EditorState): Matches {
  const query = getSearchQuery(state);
  if (!query.valid) return { count: 0, position: 0, more: false };
  const key = JSON.stringify([query.search, query.caseSensitive, query.wholeWord, query.regexp]);
  if (counted?.doc !== state.doc || counted.key !== key) {
    const starts: number[] = [];
    const cursor = query.getCursor(state);
    let match = cursor.next();
    while (!match.done && starts.length < MOST) {
      starts.push(match.value.from);
      match = cursor.next();
    }
    counted = { doc: state.doc, key, starts, more: !match.done };
  }
  const { from, empty } = state.selection.main;
  return {
    count: counted.starts.length,
    position: empty ? 0 : counted.starts.indexOf(from) + 1,
    more: counted.more,
  };
}
