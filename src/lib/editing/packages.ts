import { effectiveBuild } from "~/adapters/latex/build-config";
import { saveOpenFile } from "~/commands/actions";
import { t, tn } from "~/i18n";
import { list } from "~/i18n/format";
import { readProjectTextFile } from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { sha256Hex } from "~/lib/hash";
import { inBackground } from "~/lib/in-background";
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

/** Common classes and packages that bring another package along, or its commands. */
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
  amsthm: ["amsart.cls", "amsbook.cls", "amsproc.cls", "beamer.cls", "llncs.cls"],
  mathtools: ["newpxmath.sty", "unicode-math.sty"],
  stmaryrd: ["newtxmath.sty", "newpxmath.sty"],
  xcolor: [
    "acmart.cls", "beamer.cls", "moderncv.cls", "pgf.sty", "pgfplots.sty", "tcolorbox.sty",
    "tikz.sty",
  ],
};

/** Without these a package does nothing for what it is asked for here. */
const OPTIONS: Record<string, string> = { fontenc: "[T1]" };
const loading = (name: string): string => `\\usepackage${OPTIONS[name] ?? ""}{${name}}`;

/**
 * Whether the document loads the LaTeX package `name`, itself or through
 * something else it loads. The log of the last build names every file that was
 * read, which settles the packages nobody could list.
 */
export async function documentHas(name: string): Promise<boolean> {
  const p = project();
  // XeTeX and LuaTeX have every letter without choosing an encoding.
  if (name === "fontenc" && p && !/^(?:pdflatex|texlive-wasm)$/.test(effectiveBuild(p).engine)) {
    return true;
  }
  if (await projectUses(name)) return true;
  if (await projectTakesIn(BROUGHT_BY[name] ?? [])) return true;
  // The log breaks its lines anywhere, and MiKTeX mixes both slashes in a path.
  const log = (lastResult()?.log ?? "").replace(/\r?\n/g, "").replace(/\\/g, "/");
  return log.includes(`/${name}.sty`);
}

const LOAD_RE = /^\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{[^{}]*\}/gm;
const CLASS_RE = /^[^\S\n]*\\documentclass\s*(?:\[[^\]]*\]\s*)?\{[^{}]*\}/m;

/**
 * The change that loads `names` in the main file `text`, or null when it has no
 * preamble to put it in. It goes below the packages that are there. An indented
 * one may stand in a condition, so it does not count.
 */
export function loadPackages(
  text: string,
  names: readonly string[],
): { from: number; insert: string } | null {
  const documentClass = CLASS_RE.exec(text);
  if (!documentClass) return null;
  const body = text.indexOf("\\begin{document}");
  const preamble = body < 0 ? text : text.slice(0, body);
  const last = [...preamble.matchAll(LOAD_RE)].pop() ?? documentClass;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const line = names.map(loading).join(newline);
  const end = text.indexOf("\n", last.index + last[0].length);
  return end < 0
    ? { from: text.length, insert: newline + line }
    : { from: end + 1, insert: line + newline };
}

/** Loads LaTeX packages in the main file of the open project. */
export async function addPackages(names: readonly string[]): Promise<void> {
  const p = project();
  if (!p) return;
  const relPath = p.rootFile;
  const packages = list(names);
  const tab = openFiles().find((f) => f.relPath === relPath);
  const view = getActiveEditorView();
  try {
    const shown = tab && tab.path === activeFile()?.path ? view : null;
    const text =
      shown?.state.doc.toString() ??
      tab?.content ??
      (await readProjectTextFile(p.rootPath, relPath));
    const change = loadPackages(text, names);
    if (!change) {
      notifyError(
        t("Couldn't add {packages}", { packages }),
        t(
          "{file} has no \\documentclass line. Add {code} where the document loads its packages.",
          { file: relPath, code: names.map(loading).join(" ") },
        ),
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
      // An automatic one, because the click did not say which version to keep of
      // a file that also changed on disk.
      await saveOpenFile(p, { ...file, content, dirty: true }, { auto: true });
    }
    // The button that asked for this is gone, and with it the focus. What was
    // inserted still has a caption or a name selected to be typed over.
    view?.focus();
    notifySuccess(t("{file} now loads {packages}", { file: relPath, packages }));
  } catch (e) {
    notifyError(t("Couldn't add {packages}", { packages }), describeIpcError(e));
  }
}

/**
 * Say which of the LaTeX packages `names`, which what was just put into the text
 * needs, the document does not load. True when one is missing.
 */
export async function offerPackages(names: readonly string[], title: string): Promise<boolean> {
  if (project()?.format !== "latex") return false;
  const has = await Promise.all(names.map(documentHas));
  const missing = names.filter((_, i) => !has[i]);
  if (missing.length === 0) return false;
  const packages = list(missing);
  notifyInfo(
    title,
    tn(
      missing.length,
      "This needs the package {packages}. The document does not load it, so it does not compile yet.",
      "This needs the packages {packages}. The document does not load them, so it does not compile yet.",
      { packages },
    ),
    {
      label: t("Add {packages}", { packages }),
      run: () => inBackground(addPackages(missing)),
    },
  );
  return true;
}
