import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "vite";

/** Text out of a file, with where it is written. */
export interface Piece {
  file: string;
  line: number;
  text: string;
  /** Goes on screen as it is, and not into code that could still change it. */
  shown: boolean;
  /** One character that stands for another one, and not a text. */
  inTable?: boolean;
}

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Files of the repository with one of the extensions, below a folder of it. */
export function filesIn(dir: string, extensions: string[]): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && extensions.includes(extname(e.name)))
    .map((e) => relative(ROOT, join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .filter((f) => !f.includes("node_modules/"))
    .sort();
}

export const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

const lineAt = (source: string, offset: number): number =>
  source.slice(0, offset).split("\n").length;

/** The same text with everything a pattern finds blanked, so lines stay put. */
const without = (source: string, pattern: RegExp): string =>
  source.replace(pattern, (found) => found.replace(/[^\n]/g, " "));

/** All of a file that has no comments, or none worth telling apart. */
export function plainPieces(file: string, source: string): Piece[] {
  return source
    .split("\n")
    .map((text, i) => ({ file, line: i + 1, text, shown: true }));
}

/** Everything but the comments of YAML, TOML and the like. */
export const hashPieces = (file: string, source: string): Piece[] =>
  plainPieces(file, without(source, /(?<=^|\s)#.*$/gm));

export const cssWithoutComments = (source: string): string =>
  without(source, /\/\*[\s\S]*?\*\//g);

export const withoutHtmlComments = (source: string): string =>
  without(source, /<!--[\s\S]*?-->/g);

interface Node {
  type: string;
  start: number;
  [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** Calls back for every node of a TypeScript file, with the nodes around it. */
export function walkTypeScript(
  file: string,
  source: string,
  visit: (node: Node, parent: Node | undefined) => void,
): void {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  const go = (node: Node, parent: Node | undefined): void => {
    visit(node, parent);
    for (const value of Object.values(node)) {
      if (isNode(value)) go(value, node);
      else if (Array.isArray(value)) for (const item of value) if (isNode(item)) go(item, node);
    }
  };
  go(program as unknown as Node, undefined);
}

/** Attributes that take the name of a key and not a text. */
const KEY_ATTRIBUTES = ["shortcut", "keys"];

/** What hands a text on unchanged, as in `size ?? "none"`. */
const PASSES_ON = [
  "ConditionalExpression",
  "LogicalExpression",
  "ParenthesizedExpression",
  "TemplateLiteral",
];

const isCharacter = (value: unknown): boolean => typeof value === "string" && value.length === 1;

/** Every string, template and JSX text of a TypeScript file. */
export function typeScriptPieces(file: string, source: string): Piece[] {
  const pieces: Piece[] = [];
  const parents = new Map<Node, Node | undefined>();
  const isShown = (node: Node): boolean => {
    let around = parents.get(node);
    while (around && PASSES_ON.includes(around.type)) around = parents.get(around);
    if (around?.type === "JSXExpressionContainer") around = parents.get(around);
    if (around?.type === "JSXAttribute") {
      return !KEY_ATTRIBUTES.includes((around.name as { name: string }).name);
    }
    return around?.type === "JSXElement" || around?.type === "JSXFragment";
  };
  const add = (node: Node, text: string) =>
    pieces.push({ file, line: lineAt(source, node.start), text, shown: isShown(node) });
  walkTypeScript(file, source, (node, parent) => {
    parents.set(node, parent);
    if (node.type === "JSXText") add(node, node.value as string);
    else if (node.type === "TemplateElement") add(node, (node.value as { cooked: string }).cooked);
    else if (node.type === "Literal" && typeof node.value === "string") {
      add(node, node.value);
      const key = parent?.type === "Property" ? (parent.key as Node).value : undefined;
      if (isCharacter(key) && isCharacter(node.value)) pieces[pieces.length - 1].inTable = true;
    }
  });
  return pieces;
}

const RUST_OR_KOTLIN =
  /\/\/.*|\/\*[\s\S]*?\*\/|\bb?r(#*)"([\s\S]*?)"\1|"""([\s\S]*?)"""|"((?:[^"\\]|\\[\s\S])*)"|'(?:[^'\\\n]|\\[^\n]+?)'/g;

/** Every string of a Rust or Kotlin file. Tests of a Rust file are at its end. */
export function rustPieces(file: string, source: string): Piece[] {
  const tests = source.search(/^#\[cfg\(test\)\]\r?\nmod \w+ \{/m);
  const code = tests < 0 ? source : source.slice(0, tests);
  const pieces: Piece[] = [];
  for (const m of code.matchAll(RUST_OR_KOTLIN)) {
    const text = m[2] ?? m[3] ?? m[4];
    if (text === undefined) continue;
    pieces.push({ file, line: lineAt(code, m.index), text, shown: false });
  }
  return pieces;
}
