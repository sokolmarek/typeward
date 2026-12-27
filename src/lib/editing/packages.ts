import { saveOpenFile } from "~/commands/actions";
import { readProjectTextFile } from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { sha256Hex } from "~/lib/hash";
import { joinProjectPath } from "~/lib/project-paths";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import {
  activeFile,
  lastResult,
  openFiles,
  project,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { projectTakesIn, projectUses } from "./project-macros";

/** Common classes and packages that bring another package along. */
const BROUGHT_BY: Record<string, string[]> = {
  graphicx: [
    "acmart.cls", "beamer.cls", "elsarticle.cls", "moderncv.cls", "adjustbox.sty",
    "mathtools.sty", "overpic.sty", "pdfpages.sty", "pgf.sty", "pgfplots.sty",
    "rotating.sty", "svg.sty", "tcolorbox.sty", "tikz.sty",
  ],
  amsmath: [
    "acmart.cls", "amsart.cls", "amsbook.cls", "amsproc.cls", "beamer.cls",
    "mathtools.sty", "newtxmath.sty", "newpxmath.sty", "physics.sty", "unicode-math.sty",
  ],
  amsfonts: [
    "amsart.cls", "amsbook.cls", "amsproc.cls", "amssymb.sty", "beamer.cls",
    "newtxmath.sty", "newpxmath.sty", "unicode-math.sty",
  ],
  amssymb: ["beamer.cls", "newtxmath.sty", "newpxmath.sty", "unicode-math.sty"],
};

/**
 * Whether the document loads the LaTeX package `name`, itself or through
 * something else it loads. The log of the last build names every file that was
 * read, which settles the packages nobody could list.
 */
export async function documentHas(name: string): Promise<boolean> {
  if (await projectUses(name)) return true;
  if (await projectTakesIn(BROUGHT_BY[name] ?? [])) return true;
  // The log breaks its lines anywhere.
  return (lastResult()?.log ?? "").replace(/\r?\n/g, "").includes(`/${name}.sty`);
}

const LOAD_RE = /^\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{[^{}]*\}/gm;
const CLASS_RE = /^[^\S\n]*\\documentclass\s*(?:\[[^\]]*\]\s*)?\{[^{}]*\}/m;

/**
 * The change that loads `name` in the main file `text`, or null when it has no
 * preamble to put it in. It goes below the packages that are there. An indented
 * one may stand in a condition, so it does not count.
 */
export function loadPackage(
  text: string,
  name: string,
): { from: number; insert: string } | null {
  const documentClass = CLASS_RE.exec(text);
  if (!documentClass) return null;
  const body = text.indexOf("\\begin{document}");
  const preamble = body < 0 ? text : text.slice(0, body);
  const last = [...preamble.matchAll(LOAD_RE)].pop() ?? documentClass;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const line = `\\usepackage{${name}}`;
  const end = text.indexOf("\n", last.index + last[0].length);
  return end < 0
    ? { from: text.length, insert: newline + line }
    : { from: end + 1, insert: line + newline };
}

/** Loads the LaTeX package `name` in the main file of the open project. */
export async function addPackage(name: string): Promise<void> {
  const p = project();
  if (!p) return;
  const relPath = p.rootFile;
  const tab = openFiles().find((f) => f.relPath === relPath);
  const view = getActiveEditorView();
  try {
    const shown = tab && tab.path === activeFile()?.path ? view : null;
    const text =
      shown?.state.doc.toString() ??
      tab?.content ??
      (await readProjectTextFile(p.rootPath, relPath));
    const change = loadPackage(text, name);
    if (!change) {
      notifyError(
        `Couldn't add ${name}`,
        `${relPath} has no \\documentclass line. Add \\usepackage{${name}} where the document loads its packages.`,
      );
      return;
    }
    if (shown) {
      // In the editor, so that it can be undone like anything typed.
      shown.dispatch({ changes: change, userEvent: "input" });
    } else {
      const content = text.slice(0, change.from) + change.insert + text.slice(change.from);
      if (tab) updateFileContentByPath(tab.path, content);
      // Through a save, which looks for newer text on disk before it writes.
      const file = tab ?? {
        path: joinProjectPath(p.rootPath, relPath),
        relPath,
        baseHash: await sha256Hex(text),
      };
      await saveOpenFile(p, { ...file, content, dirty: true });
    }
    notifySuccess(`Added \\usepackage{${name}} to ${relPath}`);
  } catch (e) {
    notifyError(`Couldn't add ${name}`, describeIpcError(e));
  }
}

/**
 * Say that what was just put into the text needs the LaTeX package `name`, when
 * the document does not load it. True when it said so.
 */
export async function offerPackage(name: string, title: string, why: string): Promise<boolean> {
  if (project()?.format !== "latex" || (await documentHas(name))) return false;
  notifyInfo(title, why, { label: `Add ${name}`, run: () => void addPackage(name) });
  return true;
}
