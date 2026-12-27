import { RangeSet, RangeValue, StateField, type Range, type Text } from "@codemirror/state";
import { LATEX_LEVELS } from "~/lib/outline/parse";

/**
 * Where the environments, headings and blocks of a document begin and end. The
 * languages here are line tokenizers without a syntax tree, so folding and the
 * `\begin`/`\end` pairs read this instead. An edit rescans the lines it touched
 * and nothing else, which keeps it off the typing path of a long document.
 */
export class Mark extends RangeValue {
  constructor(
    readonly kind: "open" | "close" | "heading",
    /** Environment name, or the opening bracket for either end of a block. */
    readonly name: string,
    readonly level = 0,
    /** Behind a `%`. It still counts where a `%` is ordinary text. */
    readonly commented = false,
  ) {
    super();
  }

  override eq(other: RangeValue): boolean {
    return (
      other instanceof Mark &&
      other.kind === this.kind &&
      other.name === this.name &&
      other.level === this.level &&
      other.commented === this.commented
    );
  }
}

export type Marks = RangeSet<Mark>;
/** Marks in the full lines `text`, which starts at `offset`. */
type Scan = (text: string, offset: number) => Range<Mark>[];

function defineStructure(scan: Scan): StateField<Marks> {
  return StateField.define<Marks>({
    create: (state) => RangeSet.of(scan(state.doc.toString(), 0)),
    update(marks, tr) {
      if (!tr.docChanged) return marks;
      marks = marks.map(tr.changes);
      tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
        const from = tr.newDoc.lineAt(fromB).from;
        const { to } = tr.newDoc.lineAt(toB);
        marks = marks.update({
          filterFrom: from,
          filterTo: to,
          filter: () => false,
          add: scan(tr.newDoc.sliceString(from, to), from),
        });
      });
      return marks;
    },
  });
}

/** Whether a `%` before `index` on its line makes it a comment. */
export function inLatexComment(text: string, index: number): boolean {
  let at = text.lastIndexOf("\n", index - 1) + 1;
  for (; at < index; at++) {
    if (text[at] === "\\") at++;
    else if (text[at] === "%") return true;
  }
  return false;
}

const LATEX_MARK_RE =
  /\\(?:(begin|end)[ \t]*\{([^{}\\\n]*)\}|(part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)\*?[ \t]*[[{])/g;

const scanLatex: Scan = (text, offset) => {
  const out: Range<Mark>[] = [];
  for (const m of text.matchAll(LATEX_MARK_RE)) {
    const commented = inLatexComment(text, m.index);
    const mark = m[1]
      ? new Mark(m[1] === "begin" ? "open" : "close", m[2], 0, commented)
      : new Mark("heading", m[3], LATEX_LEVELS[m[3]], commented);
    out.push(mark.range(offset + m.index, offset + m.index + m[0].length));
  }
  return out;
};

const TYPST_LINE_RE = /[^\n]+/g;
const TYPST_HEADING_RE = /^[ \t]*(=+)[ \t]/;
// Strings, comments, escapes and inline math hide the brackets in them. A
// "//" after a colon is a web address, not a comment.
const TYPST_BRACKET_RE = /(?<!:)\/\/.*|"(?:[^"\\]|\\.)*"|\\.|\$[^$]*\$|[()[\]{}]/g;
const OPENING: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/**
 * Which of the `open` marks a closing one belongs to, or -1. A parenthesis can
 * be plain text in the prose between square brackets: one that does not fit is
 * passed over, and "]" ends the ones left open in front of it.
 */
function opened(open: string[], name: string): number {
  if (name !== "(" && name !== "{") return open.lastIndexOf(name);
  return open.at(-1) === name ? open.length - 1 : -1;
}

const scanTypst: Scan = (text, offset) => {
  const out: Range<Mark>[] = [];
  for (const { 0: line, index } of text.matchAll(TYPST_LINE_RE)) {
    const at = offset + index;
    const heading = TYPST_HEADING_RE.exec(line);
    if (heading) {
      out.push(new Mark("heading", "=", heading[1].length).range(at, at + heading[0].length));
    }
    // Only a bracket whose other half is on another line can fold.
    const open: string[] = [];
    const places: number[] = [];
    for (const m of line.matchAll(TYPST_BRACKET_RE)) {
      if (m[0].length > 1) continue;
      const from = at + m.index;
      const opening = OPENING[m[0]];
      if (!opening) {
        places[open.length] = from;
        open.push(m[0]);
        continue;
      }
      const match = opened(open, opening);
      if (match >= 0) open.length = match;
      else if (opening === "[" || open.length === 0) {
        open.length = 0;
        out.push(new Mark("close", opening).range(from, from + 1));
      }
    }
    open.forEach((name, i) => {
      out.push(new Mark("open", name).range(places[i], places[i] + 1));
    });
  }
  return out;
};

export const latexStructure = defineStructure(scanLatex);
export const typstStructure = defineStructure(scanTypst);

/** Environments whose content is text and never markup. */
const VERBATIM_RE = /^(?:verbatim\*?|Verbatim|lstlisting|minted|comment)$/;

interface FoldRange {
  from: number;
  to: number;
}

/** What a line opens: a section, or a block that ends on a later line. */
export function foldRange(doc: Text, marks: Marks, from: number, to: number): FoldRange | null {
  const c = marks.iter(from);
  while (c.value && (c.value.kind === "close" || c.value.commented)) c.next();
  // The document is one environment, and folding it would hide everything.
  if (!c.value || c.from > to || c.value.name === "document") return null;
  const start = c.value;
  const startsAt = c.to;
  const open = start.kind === "open" ? [start.name] : [];

  for (c.next(); c.value; c.next()) {
    const mark: Mark = c.value;
    const inside = open.at(-1);
    const ignored =
      inside !== undefined && VERBATIM_RE.test(inside)
        ? mark.kind !== "close" || mark.name !== inside
        : mark.commented;
    if (ignored) continue;
    // Headings stand in content, where these two are prose.
    if (start.kind === "heading" && (mark.name === "(" || mark.name === "{")) continue;
    if (mark.kind === "heading") {
      if (start.kind === "heading" && open.length === 0 && mark.level <= start.level) {
        return linesBetween(doc, to, c.from);
      }
    } else if (mark.kind === "open") {
      open.push(mark.name);
    } else if (start.kind === "heading" && open.length === 0) {
      return linesBetween(doc, to, c.from);
    } else {
      const match = opened(open, mark.name);
      if (match < 0) continue;
      open.length = match;
      if (match > 0 || start.kind === "heading") continue;
      const end = doc.lineAt(c.from);
      if (end.number - doc.lineAt(from).number < 2) return null;
      return { from: start.name.length > 1 ? to : startsAt, to: c.from };
    }
  }
  return start.kind === "heading" ? linesBetween(doc, to, doc.length + 1) : null;
}

/** The text of the lines after `from`, up to the line that holds `before`. */
function linesBetween(doc: Text, from: number, before: number): FoldRange | null {
  let line = before > doc.length ? doc.line(doc.lines) : doc.lineAt(before);
  if (before <= doc.length) line = doc.line(line.number - 1);
  while (line.from > from && line.text.trim() === "") line = doc.line(line.number - 1);
  return line.to > from ? { from, to: line.to } : null;
}
