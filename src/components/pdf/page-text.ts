/**
 * Page text as the search sees it, and the way back from a match to a place on
 * the page. Pure, so it is tested without a worker.
 *
 * Typeset text is not what people type: accents can be separate glyphs, quotes
 * and dashes are typographic, words are split at line ends. `foldPage` evens
 * that out and remembers where every character came from.
 */
import type { PtRect } from "~/components/pdf/annotation-rects";

/** The parts of a pdf.js text item the search reads. */
export interface TextRun {
  str: string;
  /** Text matrix in PDF space; the origin is the start of the baseline. */
  transform: number[];
  width: number;
  height: number;
  fontName?: string;
  hasEOL?: boolean;
}

export interface FoldedPage {
  text: string;
  /** For each character of `text`: the run it came from and its index there. */
  run: Uint32Array;
  at: Uint32Array;
}

/** A match, as a range of `FoldedPage.text`. */
export interface TextMatch {
  start: number;
  end: number;
}

/** Stands for a hyphen at a line end, which may or may not belong to the word. */
const LINE_HYPHEN = "\u00ad";

/** Accents some fonts set as glyphs of their own, next to the bare letter. */
const LOOSE_ACCENTS = new Set("\u00a8\u00af\u00b4\u00b8\u02c6\u02c7\u02d8\u02d9\u02da\u02db\u02dc\u02dd");

/** Letters with a stroke have no decomposition, and typographic marks have a
 *  plain twin on the keyboard. */
const PLAIN: Record<string, string> = {
  "\u00f8": "o",
  "\u00d8": "O",
  "\u0142": "l",
  "\u0141": "L",
  "\u0111": "d",
  "\u0110": "D",
  "\u0131": "i",
  "\u2018": "'",
  "\u2019": "'",
  "\u201a": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u201e": '"',
  "\u2010": "-",
  "\u2011": "-",
  "\u2012": "-",
  "\u2013": "-",
  "\u2014": "-",
  "\u2212": "-",
};

const WHITESPACE = /\s/u;
const MARKS = /\p{M}/gu;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const LOWERCASE = /\p{Ll}/u;
const STARTS_WITH_LETTER = /^\p{L}/u;

/** Case is kept: whether it counts is decided per query. */
function foldChar(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code < 0x80) return ch;
  if (ch === LINE_HYPHEN) return LINE_HYPHEN;
  if (LOOSE_ACCENTS.has(ch)) return "";
  let out = "";
  for (const c of ch.normalize("NFKD").replace(MARKS, "")) out += PLAIN[c] ?? c;
  return out;
}

export function foldPage(runs: readonly Pick<TextRun, "str" | "hasEOL">[]): FoldedPage {
  const out: string[] = [];
  const run: number[] = [];
  const at: number[] = [];
  const emit = (s: string, r: number, i: number) => {
    for (const c of s) {
      if (WHITESPACE.test(c)) {
        if (out.length === 0 || out[out.length - 1] === " ") continue;
        out.push(" ");
      } else {
        out.push(c);
      }
      // `text` is indexed in UTF-16 units, so a wide character takes two slots.
      for (let k = 0; k < out[out.length - 1]!.length; k++) {
        run.push(r);
        at.push(i);
      }
    }
  };
  let lineEnded = false;
  for (let r = 0; r < runs.length; r++) {
    const { str, hasEOL } = runs[r]!;
    // LaTeX's default encoding sets a grave accent with the plain backtick, just
    // before its letter. Anywhere else a backtick is a backtick.
    const grave =
      !hasEOL && str.endsWith("`") && STARTS_WITH_LETTER.test(runs[r + 1]?.str ?? "");
    const end = grave ? str.length - 1 : str.length;
    for (let i = 0; i < end; ) {
      const ch = String.fromCodePoint(str.codePointAt(i)!);
      if (lineEnded && !WHITESPACE.test(ch)) {
        lineEnded = false;
        const last = out[out.length - 1];
        const split =
          (last === "-" || last === LINE_HYPHEN) && WORD_CHAR.test(out[out.length - 2] ?? "");
        if (!split) emit(" ", r, i);
        else if (LOWERCASE.test(ch)) out[out.length - 1] = LINE_HYPHEN;
      }
      emit(foldChar(ch), r, i);
      i += ch.length;
    }
    lineEnded ||= hasEOL === true;
  }
  return { text: out.join(""), run: Uint32Array.from(run), at: Uint32Array.from(at) };
}

/** Null when the query has nothing to look for. */
export function compileQuery(query: string, matchCase: boolean): RegExp | null {
  const chars = Array.from(foldPage([{ str: query }]).text.trim()).filter((c) => c !== LINE_HYPHEN);
  if (chars.length === 0) return null;
  const source = chars
    .map((c) => (c === "-" ? `[-${LINE_HYPHEN}]` : c.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")))
    .join(`${LINE_HYPHEN}?`);
  return new RegExp(source, matchCase ? "gu" : "giu");
}

export function findMatches(text: string, query: RegExp): TextMatch[] {
  const out: TextMatch[] = [];
  for (const m of text.matchAll(query)) {
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export interface PlaceOnPage {
  /** pdf.js text styles by font name: ascent and descent in em. */
  styles: Record<string, { ascent: number; descent: number; fontFamily: string } | undefined>;
  /** PDF space to unscaled page space, top-left origin. */
  toPage: (x: number, y: number) => number[];
  /** Relative width of a piece of text in a CSS font family. */
  measure: (text: string, fontFamily: string) => number;
}

/** Bounding box of characters [from, to) of a run, in unscaled page points. */
function runRect(run: TextRun, from: number, to: number, place: PlaceOnPage): PtRect {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = run.transform;
  const along = Math.hypot(a, b) || 1;
  const up = Math.hypot(c, d) || 1;
  const style = run.fontName ? place.styles[run.fontName] : undefined;
  const family = style?.fontFamily ?? "sans-serif";
  // pdf.js reports one width per run. Sharing it out by the widths of a similar
  // font is what the selectable text layer does too, so both line up.
  const total = place.measure(run.str, family) || 1;
  const x0 = (place.measure(run.str.slice(0, from), family) / total) * run.width;
  const x1 = (place.measure(run.str.slice(0, to), family) / total) * run.width;
  const ascent = (style?.ascent || 0.8) * run.height;
  const descent = (style?.descent || -0.2) * run.height;
  const corners = [
    [x0, descent],
    [x1, descent],
    [x0, ascent],
    [x1, ascent],
  ].map(([x, y]) =>
    place.toPage(e + (a / along) * x! + (c / up) * y!, f + (b / along) * x! + (d / up) * y!),
  );
  const xs = corners.map((p) => p[0]!);
  const ys = corners.map((p) => p[1]!);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** Neighbouring pieces of one line, so a match across runs is one box. */
function joins(a: PtRect, b: PtRect): boolean {
  const overlap = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  if (overlap < 0.5 * Math.min(a.height, b.height)) return false;
  const gap = Math.max(a.left, b.left) - Math.min(a.left + a.width, b.left + b.width);
  return gap < 0.6 * Math.max(a.height, b.height);
}

/** Where a match sits on the page: one box per line it touches. */
export function matchRects(
  runs: readonly TextRun[],
  page: FoldedPage,
  match: TextMatch,
  place: PlaceOnPage,
): PtRect[] {
  const rects: PtRect[] = [];
  for (let i = match.start; i < match.end; ) {
    const r = page.run[i]!;
    const from = page.at[i]!;
    let last = from;
    for (; i < match.end && page.run[i] === r; i++) last = page.at[i]!;
    const run = runs[r]!;
    if (WHITESPACE.test(run.str.slice(from, last + 1)) && last === from) continue;
    const to = last + String.fromCodePoint(run.str.codePointAt(last) ?? 0).length;
    const rect = runRect(run, from, to, place);
    const prev = rects[rects.length - 1];
    if (prev && joins(prev, rect)) {
      const right = Math.max(prev.left + prev.width, rect.left + rect.width);
      const bottom = Math.max(prev.top + prev.height, rect.top + rect.height);
      prev.left = Math.min(prev.left, rect.left);
      prev.top = Math.min(prev.top, rect.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      rects.push(rect);
    }
  }
  return rects;
}
