import type { EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { createSignal } from "solid-js";
import type { Diagnostic } from "~/adapters/types";
import { t } from "~/i18n";
import { isTauriMobile } from "~/lib/platform";
import { toLF } from "~/lib/reviews/lines";
import { notifyInfo } from "~/lib/toast";
import { activeFile } from "~/stores/editor-store";
import { editorShown, revealEditor } from "~/stores/ui-store";

/**
 * Imperative handle for the currently-mounted CodeMirror EditorView.
 *
 * Held in module scope (not a Solid signal) because:
 *   - The view reference itself doesn't need reactivity — consumers care
 *     about the state inside it, which CM owns.
 *   - Actions that need to read cursor position / dispatch selection
 *     changes fire from outside Solid's reactive context (keyboard router,
 *     palette callbacks), and module-level access is the simplest way to
 *     stay decoupled from component refs.
 *
 * The `<CodeMirror>` component pushes the view in on mount and clears on
 * unmount; EditorPool remounts CM on file switch so this naturally tracks
 * the active file's editor.
 */
let _view: EditorView | null = null;

/** What to do in the editor of a file once it is on screen. */
let _waiting: { path: string; run: (view: EditorView) => void } | null = null;

/**
 * Reactive cursor position signals. CodeMirror pushes updates into these
 * via `pushCursor` from its updateListener; status bars + other surfaces
 * subscribe through Solid. 1-based for both line and column to match the
 * editor's own display + SyncTeX conventions.
 */
interface TextRange {
  from: number;
  to: number;
}
const [cursorLine, setCursorLineSignal] = createSignal<number | null>(null);
const [cursorCol, setCursorColSignal] = createSignal<number | null>(null);

// Undo history, cursor, and scroll are preserved across the keyed CodeMirror
// remount (LSP attach, grammar toggle) and multi-file tab switches by
// the per-path states of lib/editing/kept-states, which hold the full
// serialized EditorState of the most recent files. This store
// only tracks the live view handle + cursor signals.
export const setActiveEditorView = (v: EditorView | null): void => {
  _view = v;
  if (!v) {
    setCursorLineSignal(null);
    setCursorColSignal(null);
    setSelectedRanges([]);
    setFindIsOpen(false);
    return;
  }
  const waiting = _waiting;
  _waiting = null;
  if (waiting && waiting.path === activeFile()?.path) {
    // After the mount that registers the view, which restores the cursor.
    queueMicrotask(() => {
      if (_view === v) waiting.run(v);
    });
  }
};

export const getActiveEditorView = (): EditorView | null => _view;

/** What is selected, as document ranges. Empty when nothing is. */
const [selectedRanges, setSelectedRanges] = createSignal<readonly TextRange[]>([], {
  equals: (a, b) => a === b || (a.length === 0 && b.length === 0),
});
export { selectedRanges };

/** Called when the cursor of the active editor moves. Returns where it is. */
export const pushCursor = (state: EditorState): { line: number; col: number } => {
  const { main, ranges } = state.selection;
  const line = state.doc.lineAt(main.head);
  const at = { line: line.number, col: main.head - line.from + 1 };
  setCursorLineSignal(at.line);
  setCursorColSignal(at.col);
  setSelectedRanges(ranges.filter((r) => !r.empty).map(({ from, to }) => ({ from, to })));
  return at;
};

const [findIsOpen, setFindIsOpen] = createSignal(false);
const [findChanged, setFindChanged] = createSignal(undefined, { equals: false });
/** Whether the active editor is being searched, and a signal for everything that
 *  can change its matches or the one it is on. */
export { findChanged, findIsOpen };

/** Called on every update of the active editor. */
export const pushFind = (open: boolean): void => {
  setFindIsOpen(open);
  if (open) setFindChanged();
};

/**
 * Last cursor position per file (absolute path) of the open project. A new
 * editor for the file starts there when CodeMirror's own stash has nothing for
 * it, which is the case for the tabs of the previous session.
 */
const cursors = new Map<string, { line: number; col: number }>();

export const rememberCursor = (path: string, line: number, col: number): void => {
  cursors.set(path, { line, col });
};

export const rememberedCursor = (
  path: string,
): { line: number; col: number } | undefined => cursors.get(path);

/** The same as an offset into the document, or 0 when there is none. */
export const rememberedOffset = (path: string, doc: Text): number => {
  const last = cursors.get(path);
  if (!last) return 0;
  const line = doc.line(Math.min(last.line, doc.lines));
  return Math.min(line.from + last.col - 1, line.to);
};

export const forgetCursors = (): void => cursors.clear();

export { cursorCol, cursorLine };

/**
 * Bring the editor of the open file on screen and do something in it. The
 * PDF-only layout and the single-pane tablet layout have no editor mounted, so
 * there it comes back first and `run` follows. False when no file is open.
 */
const inOpenFile = (run: (view: EditorView) => void): boolean => {
  const path = activeFile()?.path;
  if (path === undefined) return false;
  if (_view) {
    revealEditor();
    run(_view);
  } else {
    _waiting = { path, run };
    revealEditor();
  }
  return true;
};

/** The same for an edit. The user is told when there is nothing to edit. */
const editOpenFile = (run: (view: EditorView) => void): boolean => {
  if (inOpenFile(run)) return true;
  notifyInfo(t("Open a file first"));
  return false;
};

/**
 * Show the open file, at the place `run` moves to. The editor takes the focus
 * when nothing has it, or when what has it is in the pane, drawer or sheet that
 * hides the source and goes away now. On a tablet that would bring up the
 * keyboard unasked.
 */
export const showOpenFile = (run?: () => void): void => {
  const { activeElement } = document;
  const adrift = !activeElement || activeElement === document.body || !editorShown();
  const focus = adrift && !isTauriMobile();
  inOpenFile((view) => {
    run?.();
    if (focus) view.focus();
  });
};

/** Returns the 1-based line of the primary cursor, or null if no view. */
export const currentCursorLine = (): number | null => {
  if (!_view) return null;
  const pos = _view.state.selection.main.head;
  return _view.state.doc.lineAt(pos).number;
};

/**
 * Move the cursor to the given 1-based line and scroll it into view.
 * Clamps to the document's line range so synctex output that points past
 * the end of file doesn't throw.
 */
export const setCursorLine = (line: number): void => {
  if (!_view) return;
  const total = _view.state.doc.lines;
  const clamped = Math.max(1, Math.min(total, line));
  moveCursor(_view, _view.state.doc.line(clamped).from);
};

const moveCursor = (view: EditorView, pos: number): void =>
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });

/** Where each editor marks the problems of the last build. Through this map
 *  because the marks themselves need CodeMirror, which is not in the boot
 *  bundle. */
type FindProblem = (problem: Diagnostic) => TextRange | undefined;
const problemFinders = new WeakMap<EditorView, FindProblem>();

export const setProblemFinder = (view: EditorView, find: FindProblem): void => {
  problemFinders.set(view, find);
};

const problemPlace = (problem: Diagnostic): TextRange | undefined =>
  _view ? problemFinders.get(_view)?.(problem) : undefined;

/** The line a problem of the active file is on now. */
export const currentProblemLine = (problem: Diagnostic): number => {
  if (!_view) return problem.line;
  const { doc } = _view.state;
  const place = problemPlace(problem);
  // The file may have become shorter since the build.
  return place ? doc.lineAt(place.from).number : Math.min(problem.line, doc.lines);
};

/** Move the cursor to a problem of the active file. */
export const setCursorToProblem = (problem: Diagnostic): void => {
  const place = problemPlace(problem);
  if (_view && place) moveCursor(_view, place.from);
  else setCursorLine(problem.line);
};

/**
 * Select the range `[from, to)` (0-based document offsets), scroll it into
 * view, and focus the editor. Offsets are clamped to the document; a
 * degenerate or inverted range collapses to a caret at `from`.
 */
export const setSelectionRange = (from: number, to: number): void => {
  if (!_view) return;
  const len = _view.state.doc.length;
  const a = Math.max(0, Math.min(len, from));
  const b = Math.max(0, Math.min(len, to));
  _view.focus();
  _view.dispatch(
    a < b
      ? { selection: { anchor: a, head: b }, scrollIntoView: true }
      : { selection: { anchor: a, head: a }, scrollIntoView: true },
  );
};

/**
 * Type `text` at the cursor as a keyboard would, so that brackets close and
 * completion opens the way they do for a typed character.
 */
export const typeText = (text: string): void => {
  const view = _view;
  if (!view) return;
  const { from, to } = view.state.selection.main;
  const insert = () =>
    view.state.update(view.state.replaceSelection(text), {
      userEvent: "input.type",
      scrollIntoView: true,
    });
  // Through the instance: this store is in the boot bundle, CodeMirror is not.
  const handlers = view.state.facet((view.constructor as typeof EditorView).inputHandler);
  if (handlers.some((handle) => handle(view, from, to, text, insert))) return;
  view.dispatch(insert());
};

/**
 * Replace the document range `[from, to)` with `text`, select the inserted
 * text's end, and scroll it into view. Offsets are clamped to the document.
 * The AI action dialog's Replace goes through here after its stale-selection
 * guard verified the range still holds the snapshotted text. False when there
 * is no file to change.
 */
export const replaceRange = (from: number, to: number, text: string): boolean =>
  editOpenFile((view) => {
    const len = view.state.doc.length;
    const a = Math.max(0, Math.min(len, from));
    const b = Math.max(a, Math.min(len, to));
    replaceAndFocus(view, a, b, text);
  });

/**
 * Insert `text` at the primary cursor, replacing any active selection.
 * Focuses the editor first so the user sees the cursor land on the
 * inserted text. False when there is no file to insert into.
 */
export const insertAtCursor = (text: string): boolean =>
  editOpenFile((view) => {
    const { from, to } = view.state.selection.main;
    replaceAndFocus(view, from, to, text);
  });

/** Like {@link insertAtCursor}, but what is selected stays and the text follows it.
 *  `fit` gets the characters on both sides of that place and returns what to insert. */
export const insertAfterSelection = (fit: (before: string, after: string) => string): boolean =>
  editOpenFile((view) => {
    const { to } = view.state.selection.main;
    const around = (from: number, end: number) => view.state.sliceDoc(Math.max(0, from), end);
    replaceAndFocus(view, to, to, fit(around(to - 2, to), around(to, to + 2)));
  });

const replaceAndFocus = (view: EditorView, from: number, to: number, text: string): void => {
  const insert = toLF(text);
  view.focus();
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true,
  });
};
