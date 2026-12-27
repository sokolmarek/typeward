/**
 * How a reply gets into the document: where it goes, and what is stripped or
 * restored around it. Pure, so the answers can be tested without an editor.
 */

export interface TextRange {
  from: number;
  to: number;
}

/**
 * Where a range of `before` is in `after`, or null when it was itself changed.
 * A reply takes a while, and a sync or a pull can change the file meanwhile.
 */
export function mapRange(before: string, after: string, range: TextRange): TextRange | null {
  if (before === after) return range;
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  if (range.to <= start) return range;
  const moved = after.length - before.length;
  return range.from >= before.length - end
    ? { from: range.from + moved, to: range.to + moved }
    : null;
}

/** The end of the last line that `range` touches. */
export function endOfLines(doc: string, range: TextRange): number {
  // Selecting whole lines takes the line break along.
  if (range.to > range.from && doc[range.to - 1] === "\n") return range.to - 1;
  const next = doc.indexOf("\n", range.to);
  return next === -1 ? doc.length : next;
}

const THOUGHTS_RE = /^\s*<think>[\s\S]*?<\/think>/;
const FENCED_RE = /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/;
const OPEN_FENCE_RE = /^\s*(`{3,}|~{3,})[^\n]*\n(?![\s\S]*\n\1)/;

/**
 * The bare text of a reply. Local models like to wrap it in a code fence and
 * some print their reasoning first, whatever the prompt says.
 */
export function bareReply(reply: string): string {
  const text = reply.replace(THOUGHTS_RE, "");
  const fenced = text.match(FENCED_RE);
  const wrapsAll = fenced && !fenced[2].split("\n").some((l) => l.startsWith(fenced[1]));
  // A reply that ended early has only the first line of the fence.
  return wrapsAll ? fenced[2] : text.replace(OPEN_FENCE_RE, "");
}

/**
 * A reply made to stand where `selection` stood. The whitespace around the
 * selection is kept, because models drop it and the next line would then be
 * glued to the replaced text.
 */
export function fitToSelection(reply: string, selection: string): string {
  const wasFenced = FENCED_RE.test(selection);
  const text = (wasFenced ? reply.replace(THOUGHTS_RE, "") : bareReply(reply)).trim();
  if (!text || !selection.trim()) return text;
  const lead = selection.slice(0, selection.length - selection.trimStart().length);
  const trail = selection.slice(selection.trimEnd().length);
  return `${lead}${text}${trail}`;
}

const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}";
const NEEDS_SPACE_AFTER = new RegExp(`(?![${UNSPACED}])[\\p{L}\\p{N}.,;:!?)\\]}$"'’”»]$`, "u");
const NEEDS_SPACE_BEFORE = new RegExp(`^(?![${UNSPACED}])[\\p{L}\\p{N}\\\\(\\["“«$]`, "u");

/** `text` as it stands between `before` and `after`, with the space between two words. */
export function continueAfter(before: string, text: string, after = ""): string {
  const gap = (left: string, right: string) =>
    NEEDS_SPACE_AFTER.test(left) && NEEDS_SPACE_BEFORE.test(right) ? " " : "";
  // A quote or a dollar sign after the cursor closes what was opened before it.
  const end = /^["$]/.test(after) ? "" : gap(text, after);
  return `${gap(before, text)}${text}${end}`;
}
