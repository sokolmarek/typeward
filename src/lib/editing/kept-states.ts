import { history, historyField, isolateHistory } from "@codemirror/commands";
import { foldState } from "@codemirror/language";
import { EditorState, Text, Transaction, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { fileText, lineEndingsOf } from "~/lib/editing/line-endings";
import { toLF } from "~/lib/reviews/lines";
import { rememberedOffset } from "~/stores/editor-view-store";

/**
 * Serialized editor state (doc + selection + history) plus scroll offset, kept
 * per file across the editor's remounts, bounded LRU. `doc` is retained
 * separately so restoration can verify the buffer hasn't diverged before
 * replaying stale history. Scroll is DOM state, not part of EditorState, so it
 * rides alongside; without one the editor scrolls to the cursor.
 */
interface KeptState {
  json: unknown;
  doc: string;
  scrollTop?: number;
}

const FIELDS = { history: historyField, folds: foldState };
// A replacement in the whole project keeps a state for every tab it changes, so
// that each can be undone.
const LIMIT = 40;
const kept = new Map<string, KeptState>();
/** The editors that exist now. A tab can have none. */
const live = new Map<string, EditorView>();

export function keepState(path: string, state: EditorState, scrollTop?: number): void {
  kept.delete(path);
  kept.set(path, { json: state.toJSON(FIELDS), doc: state.doc.toString(), scrollTop });
  while (kept.size > LIMIT) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
}

/** Undefined when nothing is kept, or when `text` has changed since. */
export function keptState(
  path: string,
  text: string,
  extensions: Extension[],
  withoutFolds = false,
): { state: EditorState; scrollTop?: number } | undefined {
  const entry = kept.get(path);
  if (!entry || entry.doc !== toLF(text)) return undefined;
  return {
    state: EditorState.fromJSON(
      entry.json,
      { extensions },
      withoutFolds ? { history: historyField } : FIELDS,
    ),
    scrollTop: entry.scrollTop,
  };
}

/** `was` guards against a newer editor of the same file having taken over. */
export function setLiveView(path: string, view: EditorView | null, was?: EditorView): void {
  if (view) live.set(path, view);
  else if (live.get(path) === was) live.delete(path);
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/**
 * Change the text of an open file in one step that the user can undo, whether
 * its editor is on screen, in the background, or not made yet. `text` is what
 * the store has for the tab, and the offsets are those of the editor. Returns
 * the new text, or null when the editor holds another one.
 */
export function editOpenText(
  path: string,
  text: string,
  edits: TextEdit[],
  reveal = false,
): string | null {
  const view = live.get(path);
  const [first] = edits;
  const change = {
    changes: edits,
    annotations: [Transaction.userEvent.of("input.replace"), isolateHistory.of("full")],
    // Visual editing widens what a person deletes, which would change more than
    // the user was shown.
    filter: false,
    ...(reveal && {
      selection: { anchor: first.from, head: first.from + first.insert.length },
      scrollIntoView: true,
    }),
  };
  if (view) {
    if (fileText(view.state) !== text) return null;
    view.dispatch(change);
    return fileText(view.state);
  }
  const extensions = [history(), lineEndingsOf(() => text)];
  const earlier = keptState(path, text, extensions);
  const doc = Text.of(toLF(text).split("\n"));
  const state =
    earlier?.state ??
    EditorState.create({
      doc,
      extensions,
      selection: { anchor: rememberedOffset(path, doc) },
    });
  const next = state.update(change).state;
  keepState(path, next, reveal ? undefined : earlier?.scrollTop);
  return fileText(next);
}
