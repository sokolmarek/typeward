import { invertedEffects } from "@codemirror/commands";
import {
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Range,
} from "@codemirror/state";

/**
 * The line endings of the file behind an editor. CodeMirror's document has only
 * "\n", so a CRLF file would be saved as LF after one keystroke, and every line
 * of it would show up in the next diff. This remembers what the file had, line
 * by line where it mixes them, and puts it back when the text leaves the editor.
 */
interface LineEndings {
  /** What most lines end with. New lines get this one. */
  usual: string;
  /** The line breaks that differ from it. Empty for nearly every file. */
  others: RangeSet<LineBreak>;
}

class LineBreak extends RangeValue {
  // Text typed on either side of the break is not part of it.
  override startSide = 1;
  override endSide = -1;

  constructor(readonly text: string) {
    super();
  }

  override eq(other: RangeValue): boolean {
    return other instanceof LineBreak && other.text === this.text;
  }
}

/** Null for a file that has only "\n", which then costs nothing. */
export function readLineEndings(text: string): LineEndings | null {
  if (!text.includes("\r")) return null;
  const breaks = [...text.matchAll(/\r\n?|\n/g)];
  const counts = new Map<string, number>();
  for (const [b] of breaks) counts.set(b, (counts.get(b) ?? 0) + 1);
  const [usual] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));

  const others: Range<LineBreak>[] = [];
  // Each "\r\n" before a position is one character shorter in the document.
  let shorter = 0;
  for (const m of breaks) {
    const from = m.index - shorter;
    if (m[0] !== usual) others.push(new LineBreak(m[0]).range(from, from + 1));
    shorter += m[0].length - 1;
  }
  return { usual, others: RangeSet.of(others) };
}

export const setLineEndings = StateEffect.define<LineEndings | null>();

/** The breaks an undo brings back with the text around them. */
const restoreBreaks = StateEffect.define<Range<LineBreak>[]>({
  map: (breaks, mapping) =>
    breaks.flatMap((b) => {
      const from = mapping.mapPos(b.from, 1);
      const to = mapping.mapPos(b.to, -1);
      return from < to ? [b.value.range(from, to)] : [];
    }),
});

const lineEndings = StateField.define<LineEndings | null>({
  create: () => null,
  update(value, tr) {
    if (value && tr.docChanged && value.others.size > 0) {
      value = { ...value, others: value.others.map(tr.changes) };
    }
    for (const e of tr.effects) {
      if (e.is(setLineEndings)) value = e.value;
      else if (value && e.is(restoreBreaks)) {
        value = { ...value, others: value.others.update({ add: e.value, sort: true }) };
      }
    }
    return value;
  },
});

const undoBreaks = invertedEffects.of((tr) => {
  const others = tr.startState.field(lineEndings, false)?.others;
  if (!tr.docChanged || !others?.size) return [];
  const lost: Range<LineBreak>[] = [];
  tr.changes.iterChangedRanges((fromA, toA) => {
    others.between(fromA, toA, (from, to, value) => {
      if (from >= fromA && to <= toA) lost.push(value.range(from, to));
    });
  });
  return lost.length > 0 ? [restoreBreaks.of(lost)] : [];
});

/** `text` is the file as it is on disk; `init` runs when the state is made. */
export function lineEndingsOf(text: () => string): Extension {
  return [lineEndings.init(() => readLineEndings(text())), undoBreaks];
}

/** The document as the file should hold it. */
export function fileText(state: EditorState): string {
  const { doc } = state;
  const endings = state.field(lineEndings, false);
  if (!endings) return doc.toString();
  let out = "";
  let at = 0;
  for (const c = endings.others.iter(); c.value; c.next()) {
    out += doc.sliceString(at, c.from, endings.usual) + c.value.text;
    at = c.to;
  }
  return out + doc.sliceString(at, doc.length, endings.usual);
}
