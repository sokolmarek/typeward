import type { Diagnostic } from "~/adapters/types";
import { t } from "~/i18n";
import type { Files } from "./texlive-wasm-passes";

/*
 * The document decides what is in a log, and this runs where the interface does.
 * So no pattern may look for the end of something from every start of it.
 */

/**
 * How TeX and the packages say that they did not find something. Every pattern
 * ends in the name, or part of it.
 */
const MISSING: [RegExp, (name: string) => string[]][] = [
  [/File [`'"]([^`'"\n]+)['"] not found/g, (name) => [name]],
  [/I can't find file [`']([^'\n]+)'/g, (name) => [name]],
  [/^! Font [^=\n]+=(\S+)(?!\S)[^\n]* not loadable/gm, (name) => [name]],
  [/Font (\S+) at \d+ not found/g, (name) => [name]],
  [/\(file ([^()\n]+)\): cannot open/g, (name) => [name]],
  [/^No file (\S+\.fd)\./gm, (name) => [name]],
  [/couldn't open style file (\S+\.bst)/g, (name) => [name]],
  [/find the tikz library '([^'\n]+)'/g, (name) => [`tikzlibrary${name}`]],
  [/Package biblatex Error: Style '([^'\n]+)' not found/g, (name) => [`${name}.bbx`, `${name}.cbx`]],
  [/language definition file (\S+\.ldf)/g, (name) => [name]],
];

/** Names of the files and fonts a run asked for in vain. */
export function missingNames(log: string): string[] {
  const names = new Set<string>();
  for (const [pattern, toNames] of MISSING) {
    for (const [, name] of log.matchAll(pattern)) toNames(name).forEach((n) => names.add(n));
  }
  names.delete("nullfont");
  return [...names];
}

/** The errors in what BibTeX and Biber wrote, with the .bib line where they say
 *  one. LaTeX itself only reports the citations that are missing afterwards. */
export function bibliographyErrors(
  log: string,
): { message: string; file: string; line: number }[] {
  const errors = [];
  const bibtex = /^(.+?)\n?---line (\d+) of file (.+)$/gm;
  for (const [, message, line, file] of log.matchAll(bibtex)) {
    const style = /couldn't open style file (\S+)/.exec(message)?.[1];
    errors.push({
      message: style ? `File \`${style}' not found.` : `BibTeX: ${message}`,
      // An .aux file is no source, and its line numbers mean nothing.
      file,
      line: file.endsWith(".aux") ? 1 : Number(line),
    });
  }
  let source = "";
  const found = "Found BibTeX data source '";
  for (const line of log.split("\n")) {
    const start = line.indexOf(found);
    if (start >= 0) source = line.slice(start + found.length, line.lastIndexOf("'"));
    const message = /\bERROR - (.+)$/.exec(line)?.[1];
    if (!message) continue;
    // It reads a copy under a name of its own.
    const at = /^BibTeX subsystem: \S+, line (\d+), (.+)$/.exec(message);
    errors.push({
      message: `Biber: ${at?.[2] ?? message}`,
      file: at ? source : "",
      line: at ? Number(at[1]) : 1,
    });
  }
  return errors;
}

const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

/** Counts how often `what` comes before an index. Asked for growing indexes, it
 *  goes through the content once. */
function countBefore(content: string, what: string): (index: number) => number {
  let next = content.indexOf(what);
  let count = 0;
  return (index) => {
    while (next >= 0 && next < index) {
      count++;
      next = content.indexOf(what, next + 1);
    }
    return count;
  };
}

interface Entry {
  key: string;
  line: number;
}

/** The entries of a .bbl file with the line where each one's key ends. */
function bblEntries(content: string): Entry[] {
  const breaks = countBefore(content, "\n");
  let end = 0;
  // One command per piece, so that an unclosed label is looked for in it only.
  return content.split(/(?=\\(?:bibitem|entry))/).flatMap((piece) => {
    const start = end;
    end += piece.length;
    const match = /^\\(?:entry|bibitem(?:\s*\[[^]*?\])?[\s%]*)\{([^{}]+)\}/.exec(piece);
    return match ? [{ key: match[1], line: breaks(start + match[0].length) + 1 }] : [];
  });
}

/** A key longer than this is none that anybody cites. */
const MAX_KEY = 200;

/** The entries of a .bib file with the line where each one starts. */
function bibEntries(content: string): Entry[] {
  const breaks = countBefore(content, "\n");
  return [...content.matchAll(/@\w+\s*[{(]\s*/g)].flatMap((head) => {
    const from = head.index + head[0].length;
    const key = /^([^,\s]+)\s*,/.exec(content.slice(from, from + MAX_KEY))?.[1];
    return key ? [{ key, line: breaks(head.index) + 1 }] : [];
  });
}

type Place = Pick<Diagnostic, "file" | "line">;

/** Where each entry of the project's .bib files is. */
function bibPlaces(sources: Files): Map<string, Place> {
  const places = new Map<string, Place>();
  for (const [file, bytes] of sources) {
    if (!file.endsWith(".bib")) continue;
    for (const { key, line } of bibEntries(text(bytes))) {
      if (!places.has(key)) places.set(key, { file, line });
    }
  }
  return places;
}

/**
 * LaTeX reads the bibliography from a file that is not in the project folder, so
 * an error in it arrives with a line of that file and the name of the main one.
 * This moves it to the .bib entry that the line was made from.
 */
export function locateBibliographyErrors(
  diagnostics: Diagnostic[],
  log: string,
  generated: Files,
  sources: Files,
): Diagnostic[] {
  let from = 0;
  // The .bbl files in the order in which TeX opened them.
  const openings = [...log.matchAll(/\(\.\/([^()\n]*?\.bbl)/g)];
  let openedCount = 0;
  const opens = countBefore(log, "(");
  const closes = countBefore(log, ")");
  const depths = openings.map((o) => opens(o.index) - closes(o.index));
  const opensAt = countBefore(log, "(");
  const closesAt = countBefore(log, ")");
  const entries = new Map<string, Entry[]>();
  let places: Map<string, Place> | undefined;
  return diagnostics.map((d) => {
    const at = d.severity === "error" ? log.indexOf(`! ${d.message}`, from) : -1;
    if (at < 0) return d;
    from = at + 1;
    while (openedCount < openings.length && openings[openedCount].index < at) openedCount++;
    const opened = openings[openedCount - 1];
    if (!opened || sources.has(opened[1])) return d;
    // Closed again before the error.
    if (opensAt(at) - closesAt(at) <= depths[openedCount - 1]) return d;

    const read = entries.get(opened[1]) ?? bblEntries(text(generated.get(opened[1])));
    entries.set(opened[1], read);
    let last = read.length - 1;
    while (last >= 0 && read[last].line > d.line) last--;
    if (last < 0) return d;
    const { key } = read[last];
    const message = `${d.message} ${t("This comes from the bibliography entry {key}.", { key })}`;
    places ??= bibPlaces(sources);
    const place = places.get(key);
    return place ? { ...d, message, ...place, scope: "project" } : { ...d, message, line: 1 };
  });
}

/** Files that come with a package. Anything else that is missing, such as a
 *  picture or a chapter, is the document's own. */
const PACKAGE_FILE = /\.(sty|cls|clo|def|ldf|fd|cfg|bst|bbx|cbx|lbx|code\.tex|tfm|pfb|enc)$|^tikzlibrary/;

const packageNameIn = (message: string): string | null => {
  const [name] = missingNames(message.startsWith("Font") ? `! ${message}` : message);
  if (!name) return null;
  return PACKAGE_FILE.test(name) || message.startsWith("Font") ? name : null;
};

/** Scripts that pdfTeX has no way to typeset, or no fonts that would fit an app.
 *  An accent that stands by itself belongs to them as well, and to Latin letters. */
const SCRIPT =
  /(?![\u0300-\u036f])[\p{scx=Han}\p{scx=Hangul}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Arabic}\p{scx=Hebrew}\uff00-\uffef]/u;
const SCRIPT_PACKAGE =
  /^(arab|bidi|bxjs|cjk|ctex|he8|hebrew|jlreq|jsarticle|jsbook|kotex|ltjs|luatexja|nhe8|uj(article|book|report)|xecjk|xepersian|xetexko)/i;
const SCRIPT_LANGUAGE =
  /babel Error: Unknown option [`'](arabic|chinese|farsi|hebrew|japanese|korean|persian|urdu)/;

function needsAnotherScript(message: string, missing: string | null): boolean {
  const code = /Unicode character .{0,20}\(U\+([0-9A-F]{4,6})\)/u.exec(message)?.[1];
  const point = parseInt(code ?? "0", 16);
  return (
    (point <= 0x10ffff && SCRIPT.test(String.fromCodePoint(point))) ||
    SCRIPT_PACKAGE.test(missing ?? "") ||
    SCRIPT_LANGUAGE.test(message)
  );
}

/**
 * Says in plain words what a tablet user can do about an error that comes from
 * the engine's limits, and leaves every other one as TeX wrote it. `needsMore`
 * is set when the full set of packages is likely to help.
 */
export function explain(
  diagnostics: Diagnostic[],
  packagesInstalled: boolean,
): { diagnostics: Diagnostic[]; needsMore: boolean } {
  let needsMore = false;
  const explained = diagnostics.map((d) => {
    if (d.severity !== "error") return d;
    const name = packageNameIn(d.message);
    if (needsAnotherScript(d.message, name)) {
      return {
        ...d,
        message: t(
          "LaTeX on tablets cannot typeset Chinese, Japanese, Korean, Arabic or Hebrew. A Typst project can, and so can XeLaTeX or LuaLaTeX on a computer.",
        ),
      };
    }
    if (/fontspec|XeTeX or\b|LuaTeX is required|requires (?:XeTeX|LuaTeX)/i.test(d.message)) {
      return {
        ...d,
        message: t(
          "This document needs XeLaTeX or LuaLaTeX, for example because it uses fontspec. Tablets compile with pdfLaTeX only.",
        ),
      };
    }
    if (!name) return d;
    if (packagesInstalled) {
      return {
        ...d,
        message: t(
          "This document needs {name}, which the LaTeX packages for tablets do not have. You can add the file to the project folder.",
          { name },
        ),
      };
    }
    needsMore = true;
    return {
      ...d,
      message: t(
        "This document needs {name}. Download all LaTeX packages in Settings, then compile again.",
        { name },
      ),
    };
  });
  return { diagnostics: explained, needsMore };
}
