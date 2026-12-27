import type { Diagnostic } from "~/adapters/types";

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
