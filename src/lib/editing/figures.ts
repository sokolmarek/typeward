import { isolateHistory } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { readDir } from "@tauri-apps/plugin-fs";
import type { Project } from "~/adapters/types";
import type { FormattingLanguage } from "~/commands/format-actions";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import * as ipc from "~/ipc";
import { joinProjectPath } from "~/lib/project-paths";
import { notifySuccess } from "~/lib/toast";
import { blockOf, CAPTION, type Block } from "./cells";
import { offerPackage } from "./packages";
import { environmentPairs, latexStructure, typstStructure } from "./structure";

/** Pictures that come in through the clipboard or a drop, and their markup. */

/** What each language can place. */
const PICTURES: Record<FormattingLanguage, RegExp> = {
  latex: /\.(?:png|jpe?g|pdf|eps)$/i,
  typst: /\.(?:png|jpe?g|gif|svg|webp)$/i,
  markdown: /\.(?:png|jpe?g|gif|svg|webp)$/i,
};
export const canPlace = (lang: FormattingLanguage, path: string): boolean =>
  PICTURES[lang].test(path);

const FOLDERS = ["figures", "images", "img"];

const dirOf = (relPath: string): string => relPath.slice(0, Math.max(0, relPath.lastIndexOf("/")));
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

const entriesOf = async (project: Project, dir: string) =>
  readDir(dir ? joinProjectPath(project.rootPath, dir) : project.rootPath).catch(() => []);

/** The project's own folder for pictures, next to its main file. */
export async function pictureFolder(project: Project): Promise<string> {
  const base = dirOf(project.rootFile);
  const folders = (await entriesOf(project, base)).filter((e) => e.isDirectory);
  for (const name of FOLDERS) {
    const own = folders.find((e) => e.name.toLowerCase() === name);
    if (own) return join(base, own.name);
  }
  return join(base, FOLDERS[0]);
}

const ENDINGS: Record<string, string> = { jpeg: "jpg", "svg+xml": "svg" };

/**
 * `name` without its ending, and with a "-" for all that `unsafe` matches. None
 * at the start, where the project refuses it as an option of a compiler.
 */
const stemOf = (name: string, unsafe: RegExp): string =>
  name
    .replace(/\.[^.]*$/, "")
    .replace(unsafe, "-")
    .replace(/^-+|-+$/g, "");

/** Names a picture for the day, since the clipboard has no name for it. */
export function pictureName(file: File, today = new Date()): string {
  const type = file.type.replace(/^image\//, "");
  const ending = ENDINGS[type] ?? type;
  const own = stemOf(file.name, /[^\p{L}\p{N}_-]+/gu);
  // What a browser calls every picture it has no name for.
  if (own && own !== "image") return `${own}.${ending}`;
  const two = (n: number): string => String(n).padStart(2, "0");
  const day = `${today.getFullYear()}-${two(today.getMonth() + 1)}-${two(today.getDate())}`;
  return `pasted-${day}.${ending}`;
}

let last: Promise<unknown> = Promise.resolve();
/** A name is only free until the next picture has it, so they go in one by one. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = last.then(run);
  last = mine.catch(() => {});
  return mine;
}

/** Where a picture called `name` can go in `folder` without replacing another. */
async function freePath(project: Project, folder: string, name: string): Promise<string> {
  // Other systems take names that differ only in case for the same file.
  const taken = new Set((await entriesOf(project, folder)).map((e) => e.name.toLowerCase()));
  const [stem, ending] = [name.slice(0, name.lastIndexOf(".")), name.slice(name.lastIndexOf("."))];
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem}-${n}${ending}`;
  return join(folder, free);
}

/** Writes `file` into the project's picture folder and returns where it went. */
export const savePicture = (project: Project, file: File): Promise<string> =>
  inTurn(async () => {
    const relPath = await freePath(project, await pictureFolder(project), pictureName(file));
    await ipc.writeProjectBinaryFile(
      project.rootPath,
      relPath,
      new Uint8Array(await file.arrayBuffer()),
    );
    notifyLocalPathsChanged(project.rootPath, { changed: [relPath] });
    return relPath;
  });

/** What LaTeX reads as markup even in a file name. */
const MARKUP_RE = /[%#~{}$&^]/g;

/** Copies pictures dropped on the window into the project's picture folder. */
export const importPictures = (project: Project, paths: string[]): Promise<string[]> =>
  inTurn(async () => {
    const folder = await pictureFolder(project);
    const created: string[] = [];
    for (const relPath of await ipc.importFilesIntoProject(project.rootPath, folder, paths)) {
      const name = relPath.slice(relPath.lastIndexOf("/") + 1);
      let placed = relPath;
      if (name.search(MARKUP_RE) >= 0) {
        const safe = (stemOf(name, MARKUP_RE) || "picture") + name.slice(name.lastIndexOf("."));
        placed = await freePath(project, folder, safe);
        await ipc.renameProjectFile(project.rootPath, relPath, placed);
      }
      created.push(placed);
    }
    notifyLocalPathsChanged(project.rootPath, { changed: created });
    return created;
  });

/** `relPath` as seen from the folder `from`. */
function seenFrom(from: string, relPath: string): string {
  const here = from ? from.split("/") : [];
  const there = relPath.split("/");
  while (here.length > 0 && here[0] === there[0]) {
    here.shift();
    there.shift();
  }
  return [...here.map(() => ".."), ...there].join("/");
}

/** Figures in `file` that show the pictures at `relPaths`. */
export function figuresMarkup(
  lang: FormattingLanguage,
  project: Project,
  file: string,
  relPaths: string[],
): Block {
  const blocks = relPaths.map((relPath) => figureMarkup(lang, project, file, relPath));
  return { text: blocks.map((b) => b.text).join("\n\n"), select: blocks[0]?.select };
}

function figureMarkup(
  lang: FormattingLanguage,
  project: Project,
  file: string,
  relPath: string,
): Block {
  if (lang === "markdown") {
    const target = encodeURI(seenFrom(dirOf(file), relPath)).replace(/[()]/g, "\\$&");
    return { text: `![${CAPTION}](${target})`, select: [2, 2 + CAPTION.length] };
  }
  if (lang === "typst") {
    const path = JSON.stringify(seenFrom(dirOf(file), relPath));
    return blockOf(`#figure(\n  image(${path}, width: 80%),\n  caption: [${CAPTION}],\n)`);
  }
  // LaTeX looks from the folder of the main file, whichever file asks.
  const path = seenFrom(dirOf(project.rootFile), relPath);
  const key = relPath
    .replace(/^.*\/|\.[^.]*$/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .toLowerCase();
  return blockOf(
    [
      "\\begin{figure}[h]",
      "  \\centering",
      `  \\includegraphics[width=0.8\\linewidth]{${path}}`,
      `  \\caption{${CAPTION}}`,
      `  \\label{fig:${key}}`,
      "\\end{figure}",
    ].join("\n"),
  );
}

/** Confirm new figures, with what the document still needs to show them. */
export async function reportFigures(title: string, lang: FormattingLanguage): Promise<void> {
  const lacks =
    lang === "latex" &&
    (await offerPackage(
      "graphicx",
      title,
      "The document does not load the graphicx package, which shows pictures, so it does not compile yet.",
    ));
  if (!lacks) notifySuccess(title);
}

/** Where the figure or table around `from` to `to` ends, if there is one. */
function endOfFigure(state: EditorState, from: number, to: number): number | null {
  const { doc } = state;
  const field = [latexStructure, typstStructure].find((f) => state.field(f, false));
  if (!field) {
    const [first, last] = [doc.lineAt(from).from, doc.lineAt(to).to];
    const lines = doc.sliceString(first, last);
    for (const { 0: picture, index } of lines.matchAll(/!\[[^\]]*\]\([^)]*\)/g)) {
      const start = first + index;
      if (start < from && to < start + picture.length) return last;
    }
    return null;
  }
  let end: number | null = null;
  for (const [start, other] of environmentPairs(state.field(field)).partner) {
    if (start >= from || other.from < to) continue;
    const name = other.name === "(" ? doc.sliceString(start - 6, start) : other.name;
    if (/(?:figure|table)\*?$/.test(name)) end = Math.max(end ?? 0, other.to);
  }
  return end;
}

/**
 * Puts `block` on lines of its own in place of `from` to `to`, as one step to
 * undo, with its placeholder selected. One figure cannot hold another, and the
 * cursor stays in the caption of the last one, so there it goes below.
 */
export function insertBlock(view: EditorView, block: Block, from: number, to: number): void {
  const { state } = view;
  const { doc } = state;
  const below = endOfFigure(state, from, to);
  const at = below ?? to;
  const lead = doc.sliceString(doc.lineAt(from).from, from);
  const before = below !== null ? "\n\n" : /\S/.test(lead) ? "\n" : "";
  const after = /\S/.test(doc.sliceString(at, doc.lineAt(at).to)) ? "\n" : "";
  // A caption that nobody has written yet stays for later.
  const replaced = below === null || doc.sliceString(from, to) !== CAPTION ? to - from : 0;
  const start = at - replaced + before.length;
  const [anchor, head] = block.select ?? [block.text.length, block.text.length];
  view.dispatch({
    changes: [
      { from, to: from + replaced },
      { from: at, insert: before + block.text + after },
    ],
    selection: { anchor: start + anchor, head: start + head },
    scrollIntoView: true,
    userEvent: "input.paste",
    annotations: isolateHistory.of("full"),
  });
  view.focus();
}
