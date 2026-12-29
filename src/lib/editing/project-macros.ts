import { readProjectTextFile } from "~/ipc";
import { ProjectWalk } from "~/lib/project-walk";
import { matchBrace } from "~/lib/visual/parse/scan-inline";
import { openFiles, project } from "~/stores/editor-store";
import { fsVersion } from "~/stores/watcher-store";

/** Commands by name, in the form that KaTeX takes. */
export type Macros = Record<string, string>;

const DEFINITION_RE =
  /\\(?:(newcommand|renewcommand|providecommand|DeclareMathOperator)(\*?)\s*(?:\{\s*(\\[a-zA-Z]+)\s*\}|(\\[a-zA-Z]+))\s*(?:\[\d\]\s*)?|def\s*(\\[a-zA-Z]+)(?:#\d)*)(?=\{)/g;
const MAX_BODY = 2000;

/** Those defined in `text`. One with an optional argument has no such form. */
export function macrosIn(text: string): Macros {
  const macros: Macros = {};
  for (const m of text.matchAll(DEFINITION_RE)) {
    if (/(?:^|[^\\])%/.test(text.slice(text.lastIndexOf("\n", m.index) + 1, m.index))) continue;
    const from = m.index + m[0].length;
    const to = matchBrace(text, from, MAX_BODY, false);
    if (to < 0) continue;
    const body = text.slice(from + 1, to);
    macros[m[3] ?? m[4] ?? m[5]] =
      m[1] === "DeclareMathOperator" ? `\\operatorname${m[2]}{${body}}` : body;
  }
  return macros;
}

/** Comments and other commands match without a group, so that `% \usepackage` is none. */
const TAKEN_IN_RE =
  /%[^\n]*|\\(?:(input|include|subfile|usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}|[^])/g;

const endingFor = (command: string): string =>
  /package/i.test(command) ? ".sty" : /class/i.test(command) ? ".cls" : "";

const parse = (text: string): { macros: Macros; includes: string[] } => ({
  macros: macrosIn(text),
  includes: [...text.matchAll(TAKEN_IN_RE)].flatMap(([, command, names = ""]) =>
    names
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "")
      .map((name) => name + endingFor(command)),
  ),
});

let walk: ProjectWalk<ReturnType<typeof parse>> | undefined;
let walkedRoot: string | undefined;
let walkedVersion = 0;

/** The main LaTeX file of the open project and all that it takes in. */
async function projectFiles(): Promise<ReturnType<typeof parse>[]> {
  const current = project();
  if (!current) return [];
  if (walkedRoot !== current.rootPath || !walk) {
    walkedRoot = current.rootPath;
    walk = new ProjectWalk(
      (relPath) => readProjectTextFile(current.rootPath, relPath).catch(() => null),
      (relPath) => (/\.(?:tex|ltx|sty|cls)$/i.test(relPath) ? parse : null),
    );
  }
  if (walkedVersion !== fsVersion()) {
    walkedVersion = fsVersion();
    walk.filesChanged();
  }
  const files = await walk.from(
    current.rootFile,
    (relPath) => openFiles().find((f) => f.relPath === relPath)?.content,
  );
  return files ?? [];
}

/** What the open project defines. */
export async function projectMacros(): Promise<Macros> {
  return Object.assign({}, ...(await projectFiles()).map((f) => f.macros));
}

/** Whether the open project loads one of `names`, such as "tikz.sty". */
export async function projectTakesIn(names: readonly string[]): Promise<boolean> {
  return (await projectFiles()).some((f) => f.includes.some((name) => names.includes(name)));
}

/** Whether the open project loads the LaTeX package `name`. */
export const projectUses = (name: string): Promise<boolean> => projectTakesIn([`${name}.sty`]);
