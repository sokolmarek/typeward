import { createSignal } from "solid-js";
import type { Project } from "~/adapters/types";
import { runCompile } from "~/commands/compile-runner";
import type { PtRect } from "~/components/pdf/annotation-rects";
import { t, tn } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { isTauriAndroid } from "~/lib/platform";
import { relPathWithin } from "~/lib/project-paths";
import { offsetToLine } from "~/lib/reviews/lines";
import { recordError } from "~/lib/telemetry";
import { notifyInfo, notifySuccess } from "~/lib/toast";
import { compileState, lastResult, openFiles, project } from "~/stores/editor-store";
import { allThreads } from "~/stores/review-store";

/** "share" hands the PDF to another app, which only Android offers. */
export type ExportKind = "pdf" | "share" | "zip" | "annotated" | "docx" | "html";

/** Where a viewer shows the highlight of a thread, top-origin pt. */
export type HighlightGeometry = (threadId: string) => { page: number; rects: PtRect[] } | null;

/** The export that is running. There is one at a time. */
const [exporting, setExporting] = createSignal<ExportKind | null>(null);
export { exporting };

export const openThreads = () => allThreads().filter((t) => t.status === "open");

/** Opacity of the on-screen thread band, reproduced in the exported PDF by
 *  washing the tint toward white: a Multiply blend of `1 - a(1 - c)` over a
 *  white page is the same pixel a 30%-alpha overlay paints. */
const BAND_ALPHA = 0.3;

/**
 * Resolve a theme color token to the 0-1 RGB the PDF highlight should carry, so
 * an exported comment keeps the accent the user reviews in. Reads the computed
 * color rather than the raw custom property, which lets custom themes express
 * the token in any CSS color syntax.
 */
function washedTint(token: string): [number, number, number] | undefined {
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = `var(${token})`;
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  const m = /^rgba?\(([^)]+)\)$/.exec(computed.trim());
  if (!m) return undefined;
  const parts = m[1].split(/[,\s/]+/).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) {
    return undefined;
  }
  return parts.slice(0, 3).map((c) => {
    const v = c / 255;
    return Math.min(1, Math.max(0, 1 - BAND_ALPHA * (1 - v)));
  }) as [number, number, number];
}

/** A build artifact as the backend names it: relative to the open project. */
function artifact(source: string): { root: string; rel: string } {
  const root = project()?.rootPath ?? "";
  const rel = relPathWithin(root, source);
  if (!rel) throw new Error(t("The file is outside the open project."));
  return { root, rel };
}

/**
 * Ask where to, and copy the file there. The dialog plugin extends the fs scope
 * with the picked path, so the write is allowed even outside $DOCUMENT. On
 * Android the picked place belongs to another app, so the backend does both.
 */
async function copyToChosenDest(
  source: string,
  suggested: string,
  filter: { name: string; extensions: string[] },
): Promise<boolean> {
  if (isTauriAndroid()) {
    const { root, rel } = artifact(source);
    if (!(await ipc.exportFile(root, rel, suggested))) return false;
    notifySuccess(t("Saved {name}", { name: suggested }));
    return true;
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  const { readFile, writeFile } = await import("@tauri-apps/plugin-fs");
  const dest = await save({ defaultPath: suggested, filters: [filter] });
  if (!dest) return false; // user cancelled
  await writeFile(dest, await readFile(source));
  return true;
}

async function exportAnnotated(
  p: Project,
  pdfPath: string,
  geometry?: HighlightGeometry,
): Promise<boolean> {
  // Read each thread's file once; prefer the live buffer (may hold unsaved
  // edits that shifted offsets) and fall back to disk for unopened files.
  const contentCache = new Map<string, string>();
  // Resolved once, not per thread: each read forces a style recalc.
  const tint = {
    comment: washedTint("--color-accent-1"),
    todo: washedTint("--color-warn"),
  };
  const annotations: ipc.AnnotationInput[] = [];
  for (const t of openThreads()) {
    let content = contentCache.get(t.fileRelPath);
    if (content === undefined) {
      const buf = openFiles().find((f) => f.relPath === t.fileRelPath);
      content = buf ? buf.content : await ipc.readProjectTextFile(p.rootPath, t.fileRelPath);
      contentCache.set(t.fileRelPath, content);
    }
    const geo = geometry?.(t.id) ?? null;
    annotations.push({
      file: t.fileRelPath,
      line: offsetToLine(content, t.fromOffset),
      title: t.comments[0]?.author ?? "Reviewer",
      body: t.comments.map((c) => `${c.author}: ${c.body}`).join("\n"),
      page: geo?.page,
      quads: geo?.rects,
      color: t.kind === "todo" ? tint.todo : tint.comment,
    });
  }
  const result = await ipc.exportPdfAnnotated(p, pdfPath, annotations);
  const saved = await copyToChosenDest(result.path, `${p.name}-annotated.pdf`, {
    name: "PDF",
    extensions: ["pdf"],
  });
  if (!saved) return false;
  notifySuccess(tn(result.annotated, "{n} comment placed", "{n} comments placed"));
  if (result.skipped.length > 0) {
    notifyInfo(
      tn(
        result.skipped.length,
        "{n} comment couldn't be placed",
        "{n} comments couldn't be placed",
      ),
      result.skipped
        .slice(0, 5)
        .map((s) => `${s.file}:${s.line}: ${describeIpcError(s.reason)}`)
        .join("\n"),
    );
  }
  return true;
}

/** A chapter draft lies where the PDF of the whole document belongs, and nobody
 *  means to hand in one chapter. */
async function compileWholeDocument(): Promise<void> {
  notifyInfo(
    t("Compiling the whole document first"),
    t("The PDF holds only the drafted chapter."),
  );
  await runCompile();
  if (compileState() !== "ok" || lastResult()?.chapterOnly) {
    throw new Error(t("The whole document could not be compiled, so nothing was exported."));
  }
}

/**
 * Save the open project in another form. Resolves to whether it was saved, and
 * throws what went wrong. Without the geometry of a viewer the comments are
 * placed on the lines they are on.
 */
export async function exportProject(
  kind: ExportKind,
  pdfPath: string | null,
  geometry?: HighlightGeometry,
): Promise<boolean> {
  const p = project();
  if (!p || exporting()) return false;
  setExporting(kind);
  try {
    if (kind === "zip") {
      return await copyToChosenDest(await ipc.exportProjectZip(p), `${p.name}-source.zip`, {
        name: t("Zip archive"),
        extensions: ["zip"],
      });
    }
    if (kind === "docx" || kind === "html") {
      return await copyToChosenDest(await ipc.exportPandoc(p, kind), `${p.name}.${kind}`, {
        name: kind === "docx" ? t("Word document") : t("HTML page"),
        extensions: [kind],
      });
    }
    if (!pdfPath) return false;
    if (lastResult()?.chapterOnly) {
      await compileWholeDocument();
      // The viewer placed the comments on the pages of the draft.
      geometry = undefined;
    }
    if (kind === "share") {
      const { root, rel } = artifact(pdfPath);
      await ipc.sharePdf(root, rel, `${p.name}.pdf`);
      return true;
    }
    if (kind === "annotated") return await exportAnnotated(p, pdfPath, geometry);
    return await copyToChosenDest(pdfPath, pdfPath.split(/[\\/]/).pop() ?? "document.pdf", {
      name: "PDF",
      extensions: ["pdf"],
    });
  } catch (e) {
    recordError(`export-${kind}`, `${kind} export failed`, e);
    throw e;
  } finally {
    setExporting(null);
  }
}
