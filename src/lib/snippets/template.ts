/**
 * The text of a snippet has these marks, and nothing else in it is special:
 *
 *   ${1}, ${1:hint}   a place to fill in. The same number twice is one place.
 *   ${0}              where the cursor ends up. The end of the text without it.
 *   ${selection}      what was selected, or a place to fill in.
 */
const MARK_RE = /\$\{(?:(\d{1,2})(?::([^{}\n]*))?|selection)\}/g;

/** Whether the snippet can go around selected text. */
export const usesSelection = (body: string): boolean => body.includes("${selection}");

/**
 * CodeMirror takes every `${...}` and `#{...}` for a place to fill in, and both
 * occur in the files we edit. Its own way to escape a brace puts the places
 * behind it one off, so ours go through as characters that no text has. One for
 * one, which leaves every position right once `revealText` has put them back.
 */
const HIDDEN: Record<string, string> = { "{": "\ufdd0", "}": "\ufdd1", "\t": "\ufdd2" };
const hide = (text: string, what: RegExp): string => text.replace(what, (c) => HIDDEN[c]);

export const revealText = (text: string): string =>
  text.replace(/[\ufdd0-\ufdd2]/g, (c) => "{}\t"[c.charCodeAt(0) - 0xfdd0]);

/**
 * `body` for CodeMirror's snippets, with the text that is not a place hidden.
 *
 * `selected` goes where the selection belongs. `indent` is what the line it
 * comes from starts with, which CodeMirror adds to every line of the snippet.
 */
export function toCodeMirrorSnippet(body: string, selected = "", indent = ""): string {
  const marks = [...body.matchAll(MARK_RE)];
  const places = marks.map(([, number], i) => {
    if (number !== undefined) return +number;
    // In its turn as one reads: behind the numbered places in front of it.
    return Math.max(0, ...marks.slice(0, i).map((m) => +(m[1] ?? 0))) + 0.5;
  });
  const order = [...new Set(places)].filter((n) => n > 0).sort((a, b) => a - b);

  const literal = (part: string): string => hide(part, /[{}]/g);
  let text = "";
  let at = 0;
  marks.forEach((mark, i) => {
    text += literal(body.slice(at, mark.index));
    at = mark.index + mark[0].length;
    if (mark[1] === undefined && selected) {
      const lead = /[^\n]*$/.exec(body.slice(0, mark.index))![0];
      const inner = /^\s*/.exec(lead)![0];
      // A tab at the start of a line would become one step of our indent.
      text += hide(
        selected
          .split("\n")
          .map((line, n) =>
            n === 0 ? line : inner + (line.startsWith(indent) ? line.slice(indent.length) : line),
          )
          .join("\n"),
        /[{}\t]/g,
      );
      return;
    }
    const hint = mark[2] ? `:${mark[2]}` : "";
    text += `\${${places[i] === 0 ? 0 : order.indexOf(places[i]) + 1}${hint}}`;
  });
  text += literal(body.slice(at));
  return places.includes(0) ? text : `${text}\${0}`;
}

/** `body` as it looks right after it was inserted. */
export const previewSnippet = (body: string): string =>
  body.replace(MARK_RE, (_, _number, hint?: string) => hint ?? "");
