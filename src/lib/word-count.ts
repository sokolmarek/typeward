/**
 * Counts the words a reader sees: prose, headings, captions and footnotes, and
 * not commands, math, comments, code, tables or the bibliography. One pass over
 * the text, so that a very long file takes milliseconds.
 */

export type TextKind = "latex" | "typst" | "markdown" | "plain";

interface TextRange {
  from: number;
  to: number;
}

interface WordCount {
  words: number;
  /** Files taken in from the counted part, as they are written there. */
  includes: string[];
}

/** How to read a file, or null when it holds no prose (`.bib`, `.sty`, data). */
export function textKindOf(relPath: string): TextKind | null {
  const ext = /\.([^./\\]+)$/.exec(relPath)?.[1].toLowerCase();
  if (ext === "tex" || ext === "ltx") return "latex";
  if (ext === "typ") return "typst";
  if (ext === "md" || ext === "markdown") return "markdown";
  return ext === "txt" ? "plain" : null;
}

const NEUTRAL = 1;
const LETTER = 2;
const BREAK = 3;
/** Written without spaces, where every character counts, as it does in Word. */
const IDEOGRAPH = 4;
const IDEOGRAPH_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\uD840-\uD887]/u;

const classes = new Uint8Array(0x10000);
const classify = (code: number): number => {
  const char = String.fromCharCode(code);
  if (/[\s\u2013\u2014]/.test(char)) return BREAK;
  if (IDEOGRAPH_RE.test(char)) return IDEOGRAPH;
  return /[\p{L}\p{N}]/u.test(char) ? LETTER : NEUTRAL;
};
const classOf = (code: number): number => (classes[code] ||= classify(code));

class Tally {
  words = 0;
  readonly includes: string[] = [];
  private inWord = false;
  private range = 0;

  /** `ranges` are in order and apart. */
  constructor(private readonly ranges: readonly TextRange[]) {}

  /** Whether everything before `i` was all there is to count. */
  done(i: number): boolean {
    while (this.range < this.ranges.length && i >= this.ranges[this.range].to) {
      this.range++;
      this.inWord = false;
    }
    return this.range === this.ranges.length;
  }

  char(i: number, code: number): void {
    const kind = classOf(code);
    if (kind === LETTER) this.letter(i);
    else if (kind === BREAK) this.inWord = false;
    else if (kind === IDEOGRAPH) {
      this.inWord = false;
      this.letter(i);
      this.inWord = false;
    }
  }

  /** Something at `i` that stands for a letter. */
  letter(i: number): void {
    if (this.inWord || this.done(i) || i < this.ranges[this.range].from) return;
    this.inWord = true;
    this.words++;
  }

  endWord(): void {
    this.inWord = false;
  }
}

export function countWords(
  text: string,
  kind: TextKind,
  ranges: readonly TextRange[] = [{ from: 0, to: Infinity }],
): WordCount {
  const tally = new Tally(ranges);
  COUNTERS[kind](text, tally);
  return { words: tally.words, includes: tally.includes };
}

const plain = (text: string, tally: Tally): void => {
  for (let i = 0; i < text.length && !tally.done(i); i++) tally.char(i, text.charCodeAt(i));
};

const at = (re: RegExp, text: string, i: number): RegExpExecArray | null => {
  re.lastIndex = i;
  return re.exec(text);
};

// ---- LaTeX ------------------------------------------------------------------

const UNPRINTED_ENV_RE =
  /^(?:(?:equation|align|alignat|flalign|gather|multline|eqnarray|dmath|IEEEeqnarray|displaymath|math)\*?|verbatim\*?|Verbatim|lstlisting|minted|comment|filecontents\*?|tabular[xy*]?|longtable|(?:long)?tblr|array|tikzpicture|pgfpicture|circuitikz|forest|algorithmic|thebibliography)$/;

/** Arguments of an environment that are not prose. */
const ENV_ARGS: Record<string, number> = {
  addmargin: 1, adjustbox: 1, column: 1, list: 2, minipage: 1, multicols: 1, otherlanguage: 1,
  spacing: 1, subfigure: 1, subtable: 1, wrapfigure: 2, wraptable: 2,
};

/** Arguments that are not prose, for commands whose name does not give it away. */
const COMMAND_ARGS: Record<string, number> = {
  DeclareMathOperator: 2, addbibresource: 1, addcontentsline: 3, addtocontents: 2,
  addtocounter: 2, addtolength: 2, bibliography: 1, bibliographystyle: 1, color: 1, colorbox: 1,
  documentclass: 1, fontsize: 2, foreignlanguage: 1, geometry: 1, graphicspath: 1, href: 1,
  hspace: 1, hypersetup: 1, hyphenation: 1, includegraphics: 1, includeonly: 1, index: 1,
  inputminted: 2, label: 1, let: 2, lstinputlisting: 1, lstset: 1, missingfigure: 1,
  newcommand: 2, newcounter: 1, newenvironment: 3, newlength: 1, newtheorem: 2, pagenumbering: 1,
  pagestyle: 1, parbox: 1, phantom: 1, providecommand: 2, raisebox: 1, renewcommand: 2,
  renewenvironment: 3, resizebox: 2, rule: 2, scalebox: 1, selectlanguage: 1, setcounter: 2,
  setlength: 2, tag: 1, textcolor: 1, theoremstyle: 1, thispagestyle: 1, tikzset: 1, todo: 1,
  url: 1, usepackage: 1, usetikzlibrary: 1, vspace: 1,
};
const POINTER_RE = /cite|(?:^|[a-z])ref$/i;
const INCLUDE_RE = /^(?:input|include|subfile)$/;
/** Commands that print one word, or a number with its unit. */
const WORD_RE =
  /^(?:(?:La)?TeX|LaTeXe|[gG]ls(?:pl)?|GLS|[aA]c(?:[slf]p?|p)?|acr(?:short|long|full)(?:pl)?|num|ang|SI|qty)$/;
/** A letter by itself. The spaces after it belong to the command. */
const LETTER_RE = /^(?:ss|SS|ae|AE|oe|OE|aa|AA|o|O|l|L|i|j|th|TH|dh|DH|dj|DJ|ng|NG)$/;
const BREAKING_RE =
  /^(?:footnote(?:text|mark)?|thanks|marginpar|par|newline|linebreak|q?quad|hfill|hspace|item|and)$/;

const COMMAND_RE = /\\([a-zA-Z@]+)/y;
const ENV_NAME_RE = /\s*\{([^{}\\\n]*)\}/y;
const TITLE_RE = /\\(?:sub)?title\s*(?:\[[^\]]*\]\s*)?\{/g;
const DOCUMENT_RE = /^[^%\n]*\\begin\s*\{document\}/m;
/** Far longer than any argument, so a brace that never closes costs little. */
const MAX_GROUP = 10_000;

function latex(text: string, tally: Tally): void {
  const { length } = text;

  const skipSpace = (i: number): number => {
    while (i < length && classOf(text.charCodeAt(i)) === BREAK) i++;
    return i;
  };

  /** Past the group or option that opens at `i`, or past the opening alone. */
  const closing = (i: number, close: "}" | "]"): number => {
    const end = Math.min(length, i + MAX_GROUP);
    let depth = 0;
    for (let j = i + 1; j < end; j++) {
      const c = text[j];
      if (c === "\\") j++;
      else if (c === close && depth === 0) return j + 1;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
    }
    return i + 1;
  };

  const skipOptions = (i: number): number => {
    while (text[i] === "[") i = closing(i, "]");
    return i;
  };

  const skipArguments = (i: number, count: number): number => {
    if (text[i] === "*") i++;
    while (count > 0) {
      const j = skipSpace(i);
      if (text[j] === "[") {
        i = closing(j, "]");
        continue;
      }
      const command = at(COMMAND_RE, text, j);
      if (text[j] === "{") i = closing(j, "}");
      else if (command) i = j + command[0].length;
      else break;
      count--;
    }
    return i;
  };

  /** Past the math that ends with `close`, or up to the end of the paragraph. */
  const skipMath = (i: number, close: string): number => {
    for (; i < length; i++) {
      if (text.startsWith(close, i)) return i + close.length;
      if (text[i] === "\\") i++;
      else if (text[i] === "\n" && text[skipBlank(i + 1)] === "\n") return i;
    }
    return i;
  };
  const skipBlank = (i: number): number => {
    while (text[i] === " " || text[i] === "\t" || text[i] === "\r") i++;
    return i;
  };

  const skipEnvironment = (i: number, name: string): number => {
    const end = `\\end{${name}}`;
    const begin = `\\begin{${name}}`;
    let to = text.indexOf(end, i);
    let inner = text.indexOf(begin, i);
    while (to >= 0 && inner >= 0 && inner < to) {
      to = text.indexOf(end, to + end.length);
      inner = text.indexOf(begin, inner + begin.length);
    }
    return to < 0 ? i : to + end.length;
  };

  const run = (i: number, end: number): void => {
    while (i < end && !tally.done(i)) {
      const code = text.charCodeAt(i);
      if (code === 0x25 /* % */) {
        const eol = text.indexOf("\n", i);
        i = eol < 0 ? end : eol;
      } else if (code === 0x24 /* $ */) {
        const close = text[i + 1] === "$" ? "$$" : "$";
        i = skipMath(i + close.length, close);
      } else if (code === 0x7e /* ~ */) {
        tally.endWord();
        i++;
      } else if (code === 0x2d /* - */ && text[i + 1] === "-") {
        tally.endWord();
        i += 2;
      } else if (code !== 0x5c /* \ */) {
        tally.char(i++, code);
      } else {
        const command = at(COMMAND_RE, text, i);
        const next = i + (command ? command[0].length : 2);
        const stop = command ? word(command[1], i, next) : symbol(text[i + 1], next);
        if (stop < 0) return;
        i = stop;
      }
    }
  };

  /** Where to go on after a command of one character, such as `\\` or `\'`. */
  const symbol = (char: string | undefined, next: number): number => {
    if (char === "(" || char === "[") return skipMath(next, char === "(" ? "\\)" : "\\]");
    // Accents and the hyphenation mark stand inside a word.
    if (char && "'`^\"~=.-&%$#_{}".includes(char)) return next;
    tally.endWord();
    return char === "\\" ? skipOptions(text[next] === "*" ? next + 1 : next) : next;
  };

  /** Where to go on after `\name` at `from`, or -1 at the end of the document. */
  const word = (name: string, from: number, next: number): number => {
    if (name === "begin" || name === "end") {
      const env = at(ENV_NAME_RE, text, next);
      if (!env) return next;
      tally.endWord();
      const inside = next + env[0].length;
      if (name === "end") return env[1] === "document" ? -1 : inside;
      if (UNPRINTED_ENV_RE.test(env[1])) return skipEnvironment(inside, env[1]);
      return skipArguments(skipOptions(inside), ENV_ARGS[env[1]] ?? 0);
    }
    if (LETTER_RE.test(name)) {
      tally.letter(from);
      return skipSpace(next);
    }
    if (WORD_RE.test(name)) {
      tally.letter(from);
      const args = /TeX/.test(name) ? 0 : name === "SI" || name === "qty" ? 2 : 1;
      return skipArguments(next, args);
    }
    if (INCLUDE_RE.test(name)) {
      const end = skipArguments(next, 1);
      const target = text.slice(next, end).trim().replace(/^\{|\}$/g, "").trim();
      if (target) tally.includes.push(target);
      return end;
    }
    if (name === "verb" || name === "lstinline") {
      const open = text[next] === "*" ? next + 1 : skipOptions(next);
      if (text[open] === "{") return closing(open, "}");
      const close = open < length ? text.indexOf(text[open], open + 1) : -1;
      return close < 0 ? next : close + 1;
    }
    if (name === "def" || name === "gdef") {
      const body = text.indexOf("{", next);
      return body < 0 ? next : closing(body, "}");
    }
    if (BREAKING_RE.test(name)) tally.endWord();
    if (name === "item") return next;
    const args = Object.hasOwn(COMMAND_ARGS, name)
      ? COMMAND_ARGS[name]
      : POINTER_RE.test(name)
        ? 1
        : 0;
    return args > 0 ? skipArguments(next, args) : skipOptions(next);
  };

  // Before the document begins only its title is prose.
  const document = DOCUMENT_RE.exec(text);
  const body = document ? document.index + document[0].length : 0;
  for (const m of text.slice(0, body).matchAll(TITLE_RE)) {
    const from = m.index + m[0].length;
    run(from, closing(from - 1, "}") - 1);
    tally.endWord();
  }
  run(body, length);
}

// ---- Typst ------------------------------------------------------------------

interface TypstFrame {
  /** Code, or text between square brackets. */
  code: boolean;
  /** Not part of the page, such as the body of a definition. */
  silent: boolean;
  /** Ends with the line instead of with a bracket. */
  statement?: boolean;
  /** Arguments of a function, which more of them may follow. */
  call?: "inline" | "block";
}

const TYPST_NAME_RE = /[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{N}_-]*)*/uy;
const TYPST_STRING_RE = /"(?:[^"\\]|\\[^])*"/y;
const TYPST_POINTER_RE = /@[\p{L}\p{N}_:.-]*[\p{L}\p{N}_]|<[\p{L}\p{N}_:.-]+>/uy;
const ENUMERATION_RE = /[ \t]*\d+\.(?=\s)/y;
const ADDRESS_RE = /https?:\/\/[^\s\])>]+/y;
/** Functions that leave the word they stand in whole. */
const TYPST_INLINE_RE = /^(?:emph|strong|text|smallcaps|underline|highlight|strike|sub|super|link)$/;
const TYPST_UNPRINTED_RE = /^(?:table|grid|bibliography|raw|cite|hide|metadata|state|counter)\b/;

/** Past the comment that opens at `i`. Typst nests them. */
function skipBlockComment(text: string, i: number): number {
  let depth = 0;
  for (; i < text.length; i++) {
    if (text.startsWith("/*", i)) {
      depth++;
      i++;
    } else if (text.startsWith("*/", i)) {
      i++;
      if (--depth === 0) return i + 1;
    }
  }
  return i;
}

/** Past the code between backticks that opens at `i`. */
function skipRaw(text: string, i: number): number {
  let ticks = 1;
  while (text[i + ticks] === "`") ticks++;
  if (ticks === 2) return i + 2;
  const close = text.indexOf("`".repeat(ticks), i + ticks);
  return close < 0 ? i + ticks : close + ticks;
}

function skipDollars(text: string, i: number): number {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "$") return j + 1;
  }
  return i + 1;
}

function typst(text: string, tally: Tally): void {
  const frames: TypstFrame[] = [{ code: false, silent: false }];
  let i = 0;

  const open = (char: "(" | "[" | "{", silent: boolean, call?: TypstFrame["call"]): void => {
    frames.push({ code: char !== "[", silent, call });
    i++;
  };

  /** More arguments, or a method, right behind a call. */
  const more = (silent: boolean, call: TypstFrame["call"]): void => {
    if (text[i] === ".") {
      const method = at(TYPST_NAME_RE, text, i + 1);
      const end = i + 1 + (method?.[0].length ?? 0);
      if (!method || (text[end] !== "(" && text[end] !== "[")) return;
      i = end;
    }
    const char = text[i];
    if (char === "(" || char === "[") open(char, silent, call);
  };

  const close = (): void => {
    const frame = frames.pop()!;
    i++;
    if (!frame.code && frame.call !== "inline") tally.endWord();
    if (frame.call) more(frame.silent, frame.call);
  };

  const include = (silent: boolean): void => {
    while (text[i] === " ") i++;
    const path = at(TYPST_STRING_RE, text, i);
    if (!path) return;
    i += path[0].length;
    if (!silent) tally.includes.push(path[0].slice(1, -1));
  };

  /** What follows a `#` in text. */
  const expression = (silent: boolean): void => {
    i++;
    const char = text[i];
    if (char === "(" || char === "[" || char === "{") {
      open(char, silent);
      return;
    }
    const name = at(TYPST_NAME_RE, text, i)?.[0];
    if (!name) {
      i += at(TYPST_STRING_RE, text, i)?.[0].length ?? 0;
      return;
    }
    i += name.length;
    const inline = TYPST_INLINE_RE.test(name);
    if (!inline) tally.endWord();
    if (name === "include") include(silent);
    else if (/^(?:let|set|import|show)$/.test(name)) {
      // `#show: template` wraps the document, and may be given its abstract.
      const wraps = name === "show" && text[i] === ":";
      frames.push({ code: true, silent: silent || !wraps, statement: true });
    } else if (/^(?:if|for|while|context|return)$/.test(name)) {
      frames.push({ code: true, silent, statement: true });
    } else more(silent || TYPST_UNPRINTED_RE.test(name), inline ? "inline" : "block");
  };

  while (i < text.length && !tally.done(i)) {
    const frame = frames[frames.length - 1];
    const char = text[i];
    if (frame.statement && (char === "\n" || char === ";" || char === "]")) {
      frames.pop();
      continue;
    }
    if (char === "/" && text[i + 1] === "/") {
      const eol = text.indexOf("\n", i);
      i = eol < 0 ? text.length : eol;
      continue;
    }
    if (char === "/" && text[i + 1] === "*") {
      i = skipBlockComment(text, i);
      continue;
    }
    if (char === "`") {
      i = skipRaw(text, i);
      continue;
    }
    if (char === "$") {
      i = skipDollars(text, i);
      continue;
    }

    if (frame.code) {
      if (char === '"') i += at(TYPST_STRING_RE, text, i)?.[0].length ?? 1;
      else if (char === "[" || char === "(" || char === "{") open(char, frame.silent);
      else if ((char === ")" || char === "}") && !frame.statement) close();
      else {
        const name = at(TYPST_NAME_RE, text, i)?.[0];
        i += name?.length ?? 1;
        if (name === "include") include(frame.silent);
        else if (name && text[i] === "(") open("(", frame.silent || TYPST_UNPRINTED_RE.test(name));
      }
      continue;
    }

    const code = text.charCodeAt(i);
    if (char === "#") expression(frame.silent);
    else if (char === "[") open(char, frame.silent);
    else if (char === "]" && frames.length > 1) close();
    else if (char === "\\") {
      // A line break, or a character that is text.
      if (classOf(text.charCodeAt(i + 1)) === BREAK) tally.endWord();
      i += 2;
    } else if (char === "~" || (char === "-" && text[i + 1] === "-")) {
      tally.endWord();
      i += char === "~" ? 1 : 2;
    } else if (char === "@" || char === "<") {
      i += at(TYPST_POINTER_RE, text, i)?.[0].length ?? 1;
    } else if (frame.silent) i++;
    else i = prose(text, tally, i, code);
  }
}

/** One character of text, or a list number or web address as a whole. */
function prose(text: string, tally: Tally, i: number, code: number): number {
  if (code === 0x68 /* h */) {
    const address = at(ADDRESS_RE, text, i);
    if (address) {
      tally.letter(i);
      return i + address[0].length;
    }
  }
  const number = i === 0 || text.charCodeAt(i - 1) === 0x0a ? at(ENUMERATION_RE, text, i) : null;
  if (number) return i + number[0].length;
  tally.char(i, code);
  return i + 1;
}

// ---- Markdown ---------------------------------------------------------------

const FRONT_MATTER_RE = /---\r?\n[^]*?\n---[ \t]*(?=\r?\n|$)/y;
/** A picture, the target behind a link text, a comment, and a tag. */
const MARKDOWN_SKIP_RE = /!\[[^\]\n]*\]\([^)\n]*\)|(?<=\])\([^)\n]*\)|<!--[^]*?-->|<\/?[a-zA-Z][^<>]*>/y;

function markdown(text: string, tally: Tally): void {
  let i = at(FRONT_MATTER_RE, text, 0)?.[0].length ?? 0;
  while (i < text.length && !tally.done(i)) {
    const char = text[i];
    const skipped =
      char === "!" || char === "(" || char === "<" ? at(MARKDOWN_SKIP_RE, text, i) : null;
    if (skipped) i += skipped[0].length;
    else if (char === "`") i = skipRaw(text, i);
    else if (char === "\\") i += 2;
    else i = prose(text, tally, i, text.charCodeAt(i));
  }
}

const COUNTERS: Record<TextKind, (text: string, tally: Tally) => void> = {
  latex,
  typst,
  markdown,
  plain,
};

// ---- Whole project ----------------------------------------------------------

/** `path` seen from `dir`, both inside the project, or null when it leaves it. */
function resolve(dir: string, path: string): string | null {
  const parts = path.startsWith("/") || !dir ? [] : dir.split("/");
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) return null;
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}
const dirOf = (relPath: string): string => relPath.slice(0, Math.max(0, relPath.lastIndexOf("/")));

/**
 * The words of a document that is split over several files, from its main file
 * on. Files are read once, until `filesChanged`, and counted again only when
 * their text differs.
 */
export class ProjectWords {
  private readonly counted = new Map<string, { text: string; result: WordCount }>();
  private readonly onDisk = new Map<string, Promise<string | null>>();

  /** `read` gives null for a file that is not there. */
  constructor(private readonly read: (relPath: string) => Promise<string | null>) {}

  filesChanged(): void {
    this.onDisk.clear();
  }

  /** `relPath` with the text it has now, or null when it holds no prose. */
  file(relPath: string, text: string): number | null {
    return this.count(relPath, text)?.words ?? null;
  }

  /** `openText` gives the text of a file that is open, saved or not. */
  async total(
    mainFile: string,
    openText: (relPath: string) => string | undefined = () => undefined,
  ): Promise<number | null> {
    const seen = new Set<string>();
    const visit = async (candidates: (string | null)[]): Promise<number | null> => {
      for (const relPath of candidates) {
        if (relPath === null || !textKindOf(relPath)) continue;
        if (seen.has(relPath)) return 0;
        const text = openText(relPath) ?? (await this.fromDisk(relPath));
        if (text === null) continue;
        seen.add(relPath);
        const { words, includes } = this.count(relPath, text)!;
        let sum = words;
        for (const target of includes) sum += (await visit(places(relPath, target))) ?? 0;
        return sum;
      }
      return null;
    };
    const places = (from: string, target: string): (string | null)[] => {
      if (textKindOf(from) === "typst") return [resolve(dirOf(from), target)];
      // LaTeX looks from the folder it runs in, and packages for split
      // documents also from that of the file. The ending is optional.
      const names = /\.tex$/i.test(target) ? [target] : [`${target}.tex`, target];
      return [dirOf(mainFile), dirOf(from)].flatMap((dir) => names.map((n) => resolve(dir, n)));
    };
    return visit([mainFile]);
  }

  private fromDisk(relPath: string): Promise<string | null> {
    let text = this.onDisk.get(relPath);
    if (!text) this.onDisk.set(relPath, (text = this.read(relPath)));
    return text;
  }

  private count(relPath: string, text: string): WordCount | null {
    const kind = textKindOf(relPath);
    if (!kind) return null;
    const known = this.counted.get(relPath);
    if (known?.text === text) return known.result;
    const result = countWords(text, kind);
    this.counted.set(relPath, { text, result });
    return result;
  }
}
