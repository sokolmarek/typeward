import type { Diagnostic } from "~/adapters/types";
import type { Files } from "./texlive-wasm-passes";

/**
 * How TeX and the packages say that they did not find something. Every pattern
 * ends in the name, or part of it.
 */
const MISSING: [RegExp, (name: string) => string[]][] = [
  [/File [`'"]([^'"\n]+)['"] not found/g, (name) => [name]],
  [/I can't find file [`']([^'\n]+)'/g, (name) => [name]],
  [/^! Font [^=\n]+=(\S+)[^\n]* not loadable/gm, (name) => [name]],
  [/Font (\S+) at \d+ not found/g, (name) => [name]],
  [/\(file ([^)\n]+)\): cannot open/g, (name) => [name]],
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
  for (const line of log.split("\n")) {
    source = /Found BibTeX data source '(.+)'/.exec(line)?.[1] ?? source;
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
const lineAt = (content: string, index: number): number => content.slice(0, index).split("\n").length;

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
  return diagnostics.map((d) => {
    const at = d.severity === "error" ? log.indexOf(`! ${d.message}`, from) : -1;
    if (at < 0) return d;
    from = at + 1;
    const opened = [...log.slice(0, at).matchAll(/\(\.\/([^()\n]*?\.bbl)/g)].at(-1);
    if (!opened || sources.has(opened[1])) return d;
    const since = log.slice(opened.index, at);
    if (since.split("(").length <= since.split(")").length) return d;

    const read = text(generated.get(opened[1])).split("\n").slice(0, d.line).join("\n");
    const items = /\\(?:entry|bibitem\s*(?:\[[^]*?\])?[\s%]*)\{([^}]+)\}/g;
    const key = [...read.matchAll(items)].at(-1)?.[1];
    if (!key) return d;
    const message = `${d.message} This comes from the bibliography entry ${key}.`;
    for (const [file, bytes] of sources) {
      if (!file.endsWith(".bib")) continue;
      const content = text(bytes);
      const entry = [...content.matchAll(/@\w+\s*[{(]\s*([^,\s]+)\s*,/g)].find((m) => m[1] === key);
      if (entry) {
        return { ...d, message, file, line: lineAt(content, entry.index), scope: "project" };
      }
    }
    return { ...d, message, line: 1 };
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
    if (/fontspec|XeTeX or\b|LuaTeX is required|requires (?:XeTeX|LuaTeX)/i.test(d.message)) {
      return {
        ...d,
        message:
          "This document needs XeLaTeX or LuaLaTeX, for example because it uses fontspec. Tablets compile with pdfLaTeX only.",
      };
    }
    const name = packageNameIn(d.message);
    if (!name) return d;
    if (packagesInstalled) {
      return {
        ...d,
        message: `This document needs ${name}, which the LaTeX packages for tablets do not have. You can add the file to the project folder.`,
      };
    }
    needsMore = true;
    return {
      ...d,
      message: `This document needs ${name}. Download all LaTeX packages in Settings, then compile again.`,
    };
  });
  return { diagnostics: explained, needsMore };
}
