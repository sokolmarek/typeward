import { isolateHistory } from "@codemirror/commands";
import { Text, type EditorState, type TransactionSpec } from "@codemirror/state";
import type { FormattingLanguage } from "~/commands/format-actions";
import { mathRangeAt, type MathRange } from "~/lib/editing/math-preview";
import { HOLE_RE, symbolSource, type MathSymbol } from "./symbols";

/** A dollar sign, or something that hides one. */
const DOLLARS: Record<"typst" | "markdown", RegExp> = {
  // "//" after a colon is a web address, not a comment.
  typst: /\\[^]|(?<!:)\/\/[^\n]*|\/\*[^]*?\*\/|(`+)[^]*?\1|\$/g,
  markdown: /\\[^]|(`+)[^]*?\1|\$\$?/g,
};

/** The math at `pos` in Typst or Markdown, within its paragraph. */
function dollarMath(doc: Text, pos: number, lang: "typst" | "markdown"): MathRange | null {
  const blank = (n: number): boolean => !/\S/.test(doc.line(n).text);
  let first = doc.lineAt(pos).number;
  let last = first;
  while (first > 1 && !blank(first - 1)) first--;
  while (last < doc.lines && !blank(last + 1)) last++;
  const start = doc.line(first).from;
  const text = doc.sliceString(start, doc.line(last).to);

  let open: { at: number; mark: string } | null = null;
  for (const { 0: mark, index } of text.matchAll(DOLLARS[lang])) {
    if (mark[0] !== "$") continue;
    // Next to a space, a dollar sign in Markdown is money.
    const money = (at: number): boolean => lang === "markdown" && text[at] === " ";
    if (!open || money(index - 1)) {
      if (start + index > pos) return null;
      open = money(index + mark.length) ? null : { at: index, mark };
      continue;
    }
    if (mark !== open.mark) continue;
    const range = {
      from: start + open.at,
      to: start + index + mark.length,
      bodyFrom: start + open.at + mark.length,
      bodyTo: start + index,
    };
    if (range.to >= pos) return range;
    open = null;
  }
  return null;
}

/** In the text inside of math, as in `x \text{ if } y`. */
const TEXT_IN_MATH_RE = /\\(?:text\w*|mbox|intertext)\s*\{[^{}]*$/;
/** LaTeX that only exists in text. */
const TEXT_ONLY_RE = /^(?:\\(?:text|quote|guille)|[-`'])/;

/** The math that `pos` is in, or the formula right next to it. */
function mathFor({ doc }: EditorState, pos: number, lang: FormattingLanguage): MathRange | null {
  const find = (text: Text) =>
    lang === "latex" ? mathRangeAt(text, pos) : dollarMath(text, pos, lang);
  // With something typed at the cursor. A formula that is still empty is hard to
  // tell from other things: its dollar signs open a displayed one, and its line
  // ends a paragraph.
  const math = find(doc.replace(pos, pos, Text.of(["x"])));
  if (math && math.bodyFrom <= pos && pos < math.bodyTo) {
    const before = doc.sliceString(math.bodyFrom, pos);
    if (lang === "latex" && TEXT_IN_MATH_RE.test(before)) return null;
    return { ...math, to: math.to - 1, bodyTo: math.bodyTo - 1 };
  }
  const beside = find(doc);
  return beside &&
    (pos === beside.from || pos === beside.to) &&
    doc.sliceString(beside.from, beside.bodyFrom) === "$"
    ? beside
    : null;
}

/**
 * The change that writes `symbol` in place of the selection, or around it when
 * it is one that applies to something.
 *
 * Outside of math it brings its own dollar signs. Right next to a formula it
 * becomes part of that formula, since `$a$$b$` is not two of them in any of the
 * languages: that is also what puts one symbol after the other into the same one.
 */
export function insertSymbol(
  state: EditorState,
  symbol: MathSymbol,
  lang: FormattingLanguage,
): TransactionSpec {
  let { from, to } = state.selection.main;
  let math = mathFor(state, from, lang);
  const inside = math !== null && from >= math.bodyFrom && to <= math.bodyTo;
  if (!inside && (from !== to || symbol.text)) math = null;
  const written = symbolSource(symbol, lang);
  const hole = symbol.text ? null : HOLE_RE.exec(written);

  let selected = "";
  if (hole) {
    selected = state.sliceDoc(from, to);
    if (!math) selected = selected.replace(/^\$([^$]*)\$$/, "$1");
  }
  let head = hole && !selected ? hole.index + 1 : undefined;
  let source = hole
    ? written.slice(0, hole.index + 1) + selected + written.slice(hole.index + 1)
    : written;
  /** How far behind the symbol the cursor goes. */
  let past = 0;

  if (symbol.text) {
    if (lang === "latex") {
      if (math && TEXT_ONLY_RE.test(source)) source = `\\mbox{${source}}`;
      // A command swallows the space behind it.
      else if (!math && /[a-zA-Z]$/.test(source)) source += "{}";
    }
  } else if (!math) {
    source = `$${source}$`;
    if (head !== undefined) head += 1;
  }

  if (math && !inside) {
    // Inside the spaces at its ends, which make a Typst formula a displayed one.
    const body = state.sliceDoc(math.bodyFrom, math.bodyTo);
    if (from > math.bodyTo) {
      from = math.bodyFrom + body.trimEnd().length;
      past = to - from;
    } else {
      from = math.bodyFrom + (body.length - body.trimStart().length);
    }
    to = from;
  }

  if (math && !symbol.text) {
    const before = state.sliceDoc(Math.max(0, from - 1), from);
    const after = state.sliceDoc(to, to + 2);
    // Names would run into the letters next to them.
    if (lang === "typst" && /^[\p{L}\p{N}]/u.test(source) && /[\p{L}\p{N}]/u.test(before)) {
      source = ` ${source}`;
      if (head !== undefined) head += 1;
    }
    const runsOn = lang === "typst" ? /^(?:[\p{L}\p{N}(]|\.\p{L})/u : /^[a-zA-Z]/;
    if (/[a-zA-Z]$/.test(source) && runsOn.test(after)) source += " ";
  }

  return {
    changes: { from, to, insert: source },
    selection: { anchor: from + (head ?? source.length + past) },
    scrollIntoView: true,
    userEvent: "input",
    annotations: isolateHistory.of("full"),
  };
}
