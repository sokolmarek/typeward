import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { readDir } from "@tauri-apps/plugin-fs";
import type { Project } from "~/adapters/types";
import type { FormattingLanguage } from "~/commands/format-actions";
import { notifyLocalPathsChanged } from "~/integrations/cloud/init";
import * as ipc from "~/ipc";
import { joinProjectPath } from "~/lib/project-paths";
import { blockOf, CAPTION, type Block } from "./cells";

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

/** Names a picture for the day, since the clipboard has no name for it. */
export function pictureName(file: File, today = new Date()): string {
  const type = file.type.replace(/^image\//, "");
  const ending = ENDINGS[type] ?? type;
  const own = file.name.replace(/\.[^.]*$/, "").replace(/[^\p{L}\p{N}_-]+/gu, "-");
  // What a browser calls every picture it has no name for.
  if (own && own !== "image") return `${own}.${ending}`;
  const two = (n: number): string => String(n).padStart(2, "0");
  const day = `${today.getFullYear()}-${two(today.getMonth() + 1)}-${two(today.getDate())}`;
  return `pasted-${day}.${ending}`;
}

/** Writes `file` into the project's picture folder and returns where it went. */
export async function savePicture(project: Project, file: File): Promise<string> {
  const folder = await pictureFolder(project);
  // Other systems take names that differ only in case for the same file.
  const taken = new Set((await entriesOf(project, folder)).map((e) => e.name.toLowerCase()));
  const name = pictureName(file);
  const [stem, ending] = [name.slice(0, name.lastIndexOf(".")), name.slice(name.lastIndexOf("."))];
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem}-${n}${ending}`;
  const relPath = join(folder, free);
  await ipc.writeProjectBinaryFile(
    project.rootPath,
    relPath,
    new Uint8Array(await file.arrayBuffer()),
  );
  notifyLocalPathsChanged(project.rootPath, { changed: [relPath] });
  return relPath;
}

/** Copies pictures dropped on the window into the project's picture folder. */
export async function importPictures(project: Project, paths: string[]): Promise<string[]> {
  const folder = await pictureFolder(project);
  const created: string[] = [];
  for (const relPath of await ipc.importFilesIntoProject(project.rootPath, folder, paths)) {
    // LaTeX reads these characters as markup even in a file name.
    const safe = relPath.replace(/[%#~{}$&^]/g, "-");
    if (safe !== relPath) await ipc.renameProjectFile(project.rootPath, relPath, safe);
    created.push(safe);
  }
  notifyLocalPathsChanged(project.rootPath, { changed: created });
  return created;
}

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
    return blockOf(`![${CAPTION}](${target})`);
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

/**
 * Puts `block` on lines of its own in place of `from` to `to`, as one step to
 * undo, with its placeholder selected.
 */
export function insertBlock(view: EditorView, block: Block, from: number, to: number): void {
  const { doc } = view.state;
  const line = doc.lineAt(from);
  const before = /\S/.test(doc.sliceString(line.from, from)) ? "\n" : "";
  const after = /\S/.test(doc.sliceString(to, doc.lineAt(to).to)) ? "\n" : "";
  const start = from + before.length;
  const [anchor, head] = block.select ?? [block.text.length, block.text.length];
  view.dispatch({
    changes: { from, to, insert: before + block.text + after },
    selection: { anchor: start + anchor, head: start + head },
    scrollIntoView: true,
    userEvent: "input.paste",
    annotations: isolateHistory.of("full"),
  });
  view.focus();
}
