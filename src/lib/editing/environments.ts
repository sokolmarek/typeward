import { isolateHistory } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { EditorState, Prec, type Extension, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import {
  environmentPairs,
  inLatexComment,
  latexStructure,
  VERBATIM_RE,
  type EnvironmentEnd,
} from "~/lib/editing/structure";

// The last one on the line, with its arguments and text once it has its brace.
const BEGIN_RE = /\\begin[ \t]*\{([^{}\\]+)(\}(?:(?!\\(?:begin|end)\b).)*)?$/;

/** Environments whose lines stay at the margin: a book, and text taken as it is. */
const flush = (name: string): boolean => name === "document" || VERBATIM_RE.test(name);

/** The `\\begin` the lone cursor stands behind, at the end of its line. */
function beginAtCursor(state: EditorState) {
  const { main, ranges } = state.selection;
  if (ranges.length > 1 || !main.empty || state.readOnly) return null;
  const line = state.doc.lineAt(main.head);
  const before = line.text.slice(0, main.head - line.from);
  const m = BEGIN_RE.exec(before);
  if (!m || inLatexComment(before, m.index)) return null;
  return {
    pos: main.head,
    from: line.from + m.index,
    name: m[1],
    /** The brace behind the name stands in front of the cursor. */
    closed: m[2] !== undefined,
    after: line.text.slice(main.head - line.from),
    indent: /^\s*/.exec(line.text)![0],
  };
}

/**
 * Finish the `\\begin{name` in front of the cursor with a brace and its `\\end`,
 * and `body` between them. Null where that `\\end` would be one too many.
 */
function closeEnvironment(state: EditorState, body: boolean): TransactionSpec | null {
  const begin = beginAtCursor(state);
  if (!begin || begin.closed) return null;
  const { pos, from, name, indent } = begin;
  const brace = begin.after.startsWith("}") ? 1 : 0;
  if (begin.after.slice(brace).trim() !== "") return null;

  const finished = state.update({ changes: { from: pos, to: pos + brace, insert: "}" } });
  const marks = finished.state.field(latexStructure);
  const without = marks.update({ filter: (at) => at !== from });
  const unclosed = (m: typeof marks) => environmentPairs(m).unclosed.get(name) ?? 0;
  if (unclosed(marks) <= unclosed(without)) return null;

  const start = body ? `}\n${indent}${flush(name) ? "" : state.facet(indentUnit)}` : "}";
  return {
    changes: {
      from: pos,
      to: pos + brace,
      insert: `${start}\n${indent}\\end{${name}}`,
    },
    selection: { anchor: pos + start.length },
    scrollIntoView: true,
    userEvent: "input.type",
    // Undo takes back the brace and the end together, and no typing with them.
    annotations: isolateHistory.of("full"),
  };
}

const closeOnBrace = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== "}" || from !== to || from !== view.state.selection.main.head) return false;
  const spec = closeEnvironment(view.state, false);
  if (spec) view.dispatch(spec);
  return spec !== null;
});

const enterInEnvironment = keymap.of([
  {
    key: "Enter",
    run: (view) => {
      const { state } = view;
      const begin = beginAtCursor(state);
      if (!begin) return false;
      // Inside the braces, where a line break would cut the name in two.
      if (!begin.closed) {
        const spec = closeEnvironment(state, true);
        if (spec) view.dispatch(spec);
        return spec !== null;
      }
      if (begin.after.trim() !== "" || flush(begin.name)) return false;
      const insert = `\n${begin.indent}${state.facet(indentUnit)}`;
      view.dispatch(state.replaceSelection(insert), {
        scrollIntoView: true,
        userEvent: "input",
      });
      return true;
    },
  },
]);

/** The `\\begin` or `\\end` that touches `from` to `to`, and where its name is. */
function environmentAt(state: EditorState, from: number, to: number) {
  let found: (EnvironmentEnd & { nameFrom: number }) | null = null;
  state.field(latexStructure).between(from, to, (start, end, mark) => {
    if (mark.kind === "heading") return;
    found = { from: start, to: end, name: mark.name, nameFrom: end - 1 - mark.name.length };
    return false;
  });
  return found as (EnvironmentEnd & { nameFrom: number }) | null;
}

/** An edit to the name in one half is made to the other half with it. */
const renameTogether = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const edits: { from: number; to: number; text: string }[] = [];
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    edits.push({ from, to, text: inserted.toString() });
  });
  if (edits.length !== 1) return tr;
  const [{ from, to, text }] = edits;
  const edited = environmentAt(tr.startState, from, to);
  if (!edited || from < edited.nameFrom || to > edited.to - 1) return tr;

  const { name, nameFrom } = edited;
  const { partner, unclosed, unopened } = environmentPairs(tr.startState.field(latexStructure));
  const other = partner.get(edited.from);
  // With one of that name left over, a name still being typed has taken the
  // other half of somebody else: "align" on the way to "aligned".
  if (!other || unclosed.has(name) || unopened.has(name)) return tr;
  const renamed = name.slice(0, from - nameFrom) + text + name.slice(to - nameFrom);
  if (/[{}\\%\s]/.test(renamed)) return tr;
  const end = other.to - 1;
  return [tr, { changes: { from: end - name.length, to: end, insert: renamed } }];
});

const matchMark = Decoration.mark({ class: "cm-matchingBracket" });

const showPair = EditorView.decorations.compute(["doc", "selection", latexStructure], (state) => {
  const { main } = state.selection;
  const here = main.empty ? environmentAt(state, main.head, main.head) : null;
  const other = here && environmentPairs(state.field(latexStructure)).partner.get(here.from);
  if (!here || !other) return Decoration.none;
  return Decoration.set(
    [here, other].map((e) => matchMark.range(e.from, e.to)),
    true,
  );
});

/** What the editor does with `\\begin` and `\\end` in LaTeX source. */
export function environments(options: { close: boolean; highlight: boolean }): Extension {
  return [
    latexStructure,
    // In front of the bracket closing and the plain line break.
    options.close ? [Prec.high([closeOnBrace, enterInEnvironment]), renameTogether] : [],
    options.highlight ? showPair : [],
  ];
}
