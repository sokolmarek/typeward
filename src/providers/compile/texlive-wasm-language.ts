/**
 * The order of an index and of a bibliography depends on the language. Biber
 * knows that by itself. makeindex compares bytes, which puts every accented
 * letter behind z, and BibTeX has to be told.
 */

/** Languages as babel names them, by the locale that has their order. */
const BABEL_NAMES = {
  af: "afrikaans",
  az: "azerbaijani",
  be: "belarusian",
  bg: "bulgarian",
  bs: "bosnian",
  ca: "catalan",
  cs: "czech",
  cy: "welsh",
  da: "danish",
  de: "german ngerman germanb austrian naustrian swissgerman nswissgerman",
  el: "greek polutonikogreek",
  es: "spanish",
  et: "estonian",
  fi: "finnish",
  fr: "french francais frenchb acadian canadien",
  gl: "galician",
  // The Serbian of babel is written in Latin letters, which sort as in Croatian.
  hr: "croatian serbian",
  hu: "hungarian magyar",
  hy: "armenian",
  is: "icelandic",
  it: "italian",
  ka: "georgian",
  kk: "kazakh",
  lt: "lithuanian",
  lv: "latvian",
  mk: "macedonian",
  nl: "dutch",
  no: "norsk nynorsk norwegian",
  pl: "polish",
  pt: "portuguese portuges brazilian brazil",
  ro: "romanian",
  ru: "russian",
  sk: "slovak",
  sl: "slovene slovenian",
  sq: "albanian",
  sr: "serbianc",
  sv: "swedish",
  tr: "turkish",
  uk: "ukrainian",
  vi: "vietnamese",
};
const LOCALES = new Map(
  Object.entries(BABEL_NAMES).flatMap(([locale, names]) =>
    names.split(" ").map((name) => [name, locale] as const),
  ),
);

/**
 * The locale of a document's main language, which babel writes into the .aux file
 * first. Null for English, for no babel, and for what has no order here.
 *
 * The Hungarian files replace that part of babel, for the other languages of the
 * document as well. They name the language of each line in the contents instead,
 * and an abstract in English may well come first there.
 */
export function documentLocale(aux: string): string | null {
  let main = /^\\babel@aux\{([^{}\n]+)\}/m.exec(aux)?.[1];
  if (!main) {
    const lines = new Map<string, number>();
    const inContents = /^\\@writefile\{toc\}\{\\select@language\{([^{}\n]+)\}/gm;
    for (const [, name] of aux.matchAll(inContents)) lines.set(name, (lines.get(name) ?? 0) + 1);
    main = [...lines].reduce((a, b) => (b[1] >= a[1] ? b : a), ["", 0])[0];
  }
  return LOCALES.get(main) ?? null;
}

/** The arguments that make BibTeX sort by a language. Only the second one does,
 *  and it needs the first. The tables are named in scripts/fetch-texlive.lib.mjs.
 *  Without them it would take the language of the tablet. */
export const bibtexLocaleArgs = (locale: string | null): string[] => {
  const order = locale ?? "en";
  return ["-l", order, "-o", order];
};

interface Level {
  key: string;
  /** What is printed, when it is not the key. */
  text: string | null;
}

/** The argument of `\index{level!key@text|format}`, where `"` quotes the next
 *  character unless a backslash is in front of it. `format` keeps its bar. */
function parseEntry(body: string): { levels: Level[]; format: string } {
  const levels: Level[] = [{ key: "", text: null }];
  for (let i = 0; i < body.length; i++) {
    const level = levels[levels.length - 1];
    let piece = body[i];
    if (piece === "|") return { levels, format: body.slice(i) };
    if (piece === "!") {
      levels.push({ key: "", text: null });
      continue;
    }
    if (piece === "@" && level.text === null) {
      level.text = "";
      continue;
    }
    const next = body[i + 1] ?? "";
    if (piece === '"' || (piece === "\\" && /["\\]/.test(next))) {
      piece += next;
      i++;
    }
    if (level.text === null) level.key += piece;
    else level.text += piece;
  }
  return { levels, format: "" };
}

/** Letters whose first bytes grow. makeindex leaves a gap in the index where the
 *  first byte of a key changes, and never prints the key itself. */
const groupMark = (group: number): string =>
  group < 26
    ? String.fromCharCode(97 + group)
    : String.fromCodePoint(Math.min(0xc0 + (group - 26) * 0x40, 0x7c0));

/** Sorts before every letter, in the group that makeindex has for symbols. */
const SYMBOLS = "*";

/** A key for every word that puts them into the order of the language, bytewise. */
function sortKeys(words: Iterable<string>, locale: string): Map<string, string> {
  const order = new Intl.Collator(locale, { numeric: true });
  const sameLetter = new Intl.Collator(locale, { sensitivity: "base" });
  const sorted = [...words]
    .map((word) => ({ word, plain: word.replace(/"([^])/g, "$1") }))
    .sort((a, b) => order.compare(a.plain, b.plain));
  let group = -1;
  let letter = "";
  return new Map(
    sorted.map(({ word, plain }, i) => {
      const first = /^\p{L}\p{M}*/u.exec(plain)?.[0];
      if (first && (group < 0 || sameLetter.compare(first, letter) !== 0)) {
        group++;
        letter = first;
      }
      const mark = group < 0 ? SYMBOLS : groupMark(group);
      return [word, mark + String(i).padStart(6, "0")];
    }),
  );
}

/** An .idx file with keys that makeindex sorts into the order of the language. */
export function withSortKeys(bytes: Uint8Array, locale: string | null): Uint8Array {
  if (!locale) return bytes;
  let idx: string;
  try {
    idx = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // A document in an old encoding. Decoding it would lose its accents.
    return bytes;
  }
  const START = "\\indexentry{";
  const lines = idx.split("\n").map((line) => {
    const page = line.lastIndexOf("}{");
    return line.startsWith(START) && page > 0 && line.endsWith("}")
      ? { ...parseEntry(line.slice(START.length, page)), rest: line.slice(page) }
      : line;
  });
  const words = new Set<string>();
  for (const line of lines) {
    if (typeof line !== "string") for (const { key } of line.levels) words.add(key);
  }
  const keys = sortKeys(words, locale);
  const sortable = lines.map((line) => {
    if (typeof line === "string") return line;
    const levels = line.levels.map(({ key, text }) => `${keys.get(key)}@${text ?? key}`);
    return START + levels.join("!") + line.format + line.rest;
  });
  return new TextEncoder().encode(sortable.join("\n"));
}
