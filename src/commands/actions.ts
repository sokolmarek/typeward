import { createSignal } from "solid-js";
import { t, tn } from "~/i18n";
import { describeIpcError, ipcErrorText, isNotUtf8Error } from "~/lib/errors";
import { notifyChoice, notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { perfDiscard, perfMark } from "~/lib/perf-marks";
import type { EditorAdapter, Project, ProjectFormat } from "~/adapters/types";
import { LatexAdapter } from "~/adapters/latex/LatexAdapter";
import { effectiveBuild } from "~/adapters/latex/build-config";
import { matchSelectionToSource } from "~/lib/pdf-annotations/anchor";
import type { CreateThreadInput } from "~/lib/pdf-annotations/types";
import { lineRange, toLF } from "~/lib/reviews/lines";
import { localAuthor } from "~/lib/reviews/identity";
import { createThread } from "~/lib/reviews/types";
import { addThread, requestReviewPanelIntent } from "~/stores/review-store";
import { TypstAdapter } from "~/adapters/typst/TypstAdapter";
import { pathRelativeToProjectRoot } from "~/adapters/latex/synctex";
import { setSyncDialog, suffixWithConflict } from "~/integrations/cloud/core";
import { hasSyncConflict, notifyLocalSave } from "~/integrations/cloud/init";
import * as ipc from "~/ipc";
import { isTauriMobile } from "~/lib/platform";
import { sha256Hex } from "~/lib/hash";
import {
  autosaveHeld,
  holdAutosave,
  lastWritten,
  noteWritten,
  queueOnFile,
} from "~/lib/autosave/save-queue";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import { listen } from "@tauri-apps/api/event";
import {
  activeFile,
  adoptDiskContent,
  appendLiveLog,
  bumpPdfVersion,
  clearLiveLog,
  clearScrollAnchor,
  closeFile,
  compileState,
  discardTab,
  lastResult,
  markDiskConflict,
  markFileSaved,
  markSaveFailed,
  openFiles,
  pdfViewportTop,
  pendingSave,
  project,
  requestGotoSource,
  requestPdfScroll,
  requestScrollAnchor,
  setCompileState,
  setLastResult,
  type OpenFile,
} from "~/stores/editor-store";
import { currentCursorLine } from "~/stores/editor-view-store";
import type { SectionId, SettingId } from "~/screens/settings/settings-index";
import { setPreviousRoute, setSettingsSectionIntent } from "~/stores/nav-store";
import { editorSettings } from "~/stores/settings-store";
import {
  consolePosition,
  editorLayout,
  focusMode,
  previewDetached,
  requestLogsTab,
  setEditorLayout,
  setFocusMode,
  setPreviewDetached,
  showConsoleForErrors,
} from "~/stores/ui-store";
import {
  activePane,
  logsAreSheet,
  onePaneAtATime,
  setLogsSheetOpen,
} from "~/stores/viewport-store";
import { isTabletLayout } from "~/stores/layout-mode";
import {
  navigateTo,
  setPaletteOpen,
  setRequestNewProject,
  togglePalette,
} from "./palette-store";
import {
  COMPILE_CANCELLED,
  beginCompileAttempt,
  cancelCompile,
  currentCompileId,
  endCompileAttempt,
  setCompileRunners,
  wasCancelledEarly,
} from "./compile-runner";

/**
 * Single point that maps a project's format to its adapter. EditorScreen
 * imports this too. Backed by an exhaustive `Record<ProjectFormat, ...>` so
 * TypeScript forces an entry per format union member — add new adapters here
 * only, and a missed one is a compile error rather than a silent no-op.
 */
const ADAPTERS: Record<ProjectFormat, EditorAdapter> = {
  latex: LatexAdapter,
  typst: TypstAdapter,
};

export const adapterFor = (p: Project): EditorAdapter => ADAPTERS[p.format];

/** Re-exported from the LaTeX SyncTeX module; kept on this path for the
 *  inverse-search call site + its unit test. */
export { pathRelativeToProjectRoot };

// ----- Editor actions ------------------------------------------------------

export async function saveActiveFile(): Promise<void> {
  const file = activeFile();
  const p = project();
  if (!file || !p) return;
  await saveOpenFile(p, file);
}

/**
 * Persist one open buffer: conflict-guarded write, cloud push notify, and the
 * auto-compile branch. Shared by the explicit save path and autosave. Resolves
 * to whether the file was written.
 *
 * `file` is an immutable store snapshot, and other saves of the same file may
 * run first, so what to write is decided when this save gets its turn. Using
 * the snapshot itself would put older text over newer, and would take this
 * app's own previous write for someone else's change.
 *
 * `auto` marks a save the user did not ask for. It never writes a file that is
 * waiting for the user's decision, nor any open tab while saves are held.
 */
export function saveOpenFile(
  p: Project,
  file: OpenFile,
  opts?: { auto?: boolean },
): Promise<boolean> {
  return queueOnFile(file.path, async () => {
    const current = pendingSave(p.rootPath, file);
    if (!current) return false;
    const held = autosaveHeld() && openFiles().includes(current);
    if (opts?.auto && (held || current.diskConflict)) return false;
    await writeBufferWithConflictGuard(p, current);
    notifyLocalSave(p.rootPath, [current.relPath]);
    recordHistorySnapshots(p.rootPath, [current.relPath]);
    // Auto-compile rides the per-file save path only: compileActiveProject
    // saves via saveAllDirtyFiles, so this can't recurse. LaTeX honors the
    // per-project override; Typst uses the global setting. Guard against a
    // stale autosave flush (from a switched-away tab) compiling a project the
    // user has already left.
    const autoCompile =
      p.format === "latex" ? effectiveBuild(p).autoCompile : editorSettings().autoCompile;
    if (autoCompile && p.rootPath === project()?.rootPath) compileSavedText();
    return true;
  });
}

/**
 * Fire-and-forget version-history snapshots after a successful save. History
 * must never block or fail a save — the Rust side owns every policy gate
 * (dedupe, 5-minute throttle, extension/size limits), so this is a plain
 * notification; failures land in telemetry only. Bulletproof like
 * `recordError`: even a synchronous throw from the IPC layer can't reach the
 * save path.
 */
function recordHistorySnapshots(rootPath: string, relPaths: string[]): void {
  for (const rel of relPaths) {
    try {
      void ipc.historyRecord(rootPath, rel).catch((e) => {
        recordError("history-record", `history snapshot failed for ${rel}`, e);
      });
    } catch (e) {
      recordError("history-record", `history snapshot failed for ${rel}`, e);
    }
  }
}

/** Thrown when some open files could not be saved. Names every one of them. */
export class UnsavedFilesError extends Error {
  constructor(files: { relPath: string; reason: string }[]) {
    super(
      files.length === 1
        ? t('Could not save "{file}": {reason}', {
            file: files[0].relPath,
            reason: files[0].reason,
          })
        : tn(
            files.length,
            "Could not save {n} file: {files}",
            "Could not save {n} files: {files}",
            {
              files: files
                .map((f) => t('"{file}" ({reason})', { file: f.relPath, reason: f.reason }))
                .join(", "),
            },
          ),
    );
    this.name = "UnsavedFilesError";
  }
}

/**
 * Flush every dirty open buffer to disk and return the paths written. A
 * multi-file LaTeX project compiles `\input{}`-ed children from disk, so saving
 * only the active tab would compile stale content for every other edited file.
 *
 * One file that cannot be saved does not stop the others; the error at the end
 * names each failure.
 *
 * `undecided` says what to do with a file that also changed on disk and still
 * waits for the user's choice: `settle-active` when the user pressed save, which
 * answers for the file in front but not for one in another tab; `settle-all` when
 * they asked to save files that were listed by name; `skip` when the disk version
 * will do; otherwise it counts as a failure.
 */
export async function saveAllDirtyFiles(opts?: {
  undecided?: "settle-active" | "settle-all" | "skip";
}): Promise<string[]> {
  const p = project();
  const dirty = openFiles().filter((f) => f.dirty);
  if (!p || dirty.length === 0) return [];
  const active = activeFile()?.tabId;
  const saved: string[] = [];
  const failed: { relPath: string; reason: string }[] = [];
  const save = async (file: OpenFile): Promise<void> => {
    try {
      await queueOnFile(file.path, async () => {
        const current = pendingSave(p.rootPath, file);
        if (!current) return;
        const settles =
          opts?.undecided === "settle-all" ||
          (opts?.undecided === "settle-active" && current.tabId === active);
        if (current.diskConflict && !settles) {
          if (opts?.undecided) return;
          throw current.diskConflict === "deleted"
            ? t("it was deleted on disk. Save it again or close it first.")
            : t("it also changed on disk. Choose which version to keep first.");
        }
        await writeBufferWithConflictGuard(p, current);
        saved.push(current.relPath);
      });
    } catch (e) {
      failed.push({ relPath: file.relPath, reason: describeIpcError(e) });
    }
  };
  // Every file joins its queue now. One that waited for the others first could
  // be edited, saved and closed by then, and its captured text would go over
  // the newer text.
  await Promise.all(dirty.map(save));
  if (saved.length > 0) {
    notifyLocalSave(p.rootPath, saved);
    recordHistorySnapshots(p.rootPath, saved);
  }
  if (failed.length > 0) throw new UnsavedFilesError(failed);
  return saved;
}

/**
 * Write one buffer to disk, but first detect the case where the on-disk file
 * changed underneath the buffer since it was loaded (the classic save-after-
 * pull hazard: a cloud pull writes a collaborator's edit to disk while the
 * stale buffer still holds the old content). Blindly writing would silently
 * revert that edit, and because the sync engine already advanced its per-file
 * rev at pull time, its own conflict machinery can never recover it. When the
 * live disk hash differs from the hash the buffer was loaded from, preserve
 * the newer disk copy in a `.conflict-<ISO>` sidecar before overwriting, so
 * the other version stays recoverable and visible in the file tree.
 */
async function writeBufferWithConflictGuard(p: Project, file: OpenFile): Promise<void> {
  // Hashed before the write, so the buffer turns clean and gets its new base
  // hash in one step.
  const hash = await sha256Hex(file.content);
  try {
    await preserveConflictingDiskCopy(p, file);
    await ipc.writeProjectTextFile(p.rootPath, file.relPath, file.content);
  } catch (e) {
    recordError("save-failed", `write_project_text_file failed for ${file.relPath}`, e);
    markSaveFailed(file.tabId, describeIpcError(e));
    throw e;
  }
  noteWritten(file.path, hash);
  markFileSaved(file.tabId, file.content, hash);
  if (compileRun && p.rootPath === project()?.rootPath) compileRun.missedText = true;
}

async function preserveConflictingDiskCopy(p: Project, file: OpenFile): Promise<void> {
  // No recorded origin hash (e.g. a conflict-inspection tab) → nothing to
  // compare against; fall through to a plain write.
  if (!file.baseHash && !file.diskConflict) return;
  let disk: string;
  try {
    disk = await ipc.readProjectTextFile(p.rootPath, file.relPath);
  } catch (e) {
    if (isNotUtf8Error(e)) {
      // Replaced by another program since it was opened. Its text cannot be
      // compared, and a copy of the bytes is the only way not to lose it.
      const copy = await ipc.duplicateProjectFile(p.rootPath, file.relPath);
      notifyError(
        t("Overwrote newer changes on disk"),
        t(
          '"{file}" had been replaced by a file that is not UTF-8. That version was preserved as "{copy}".',
          { file: file.relPath, copy },
        ),
      );
    }
    // Otherwise it is missing (never saved, or deleted): the normal write path.
    return;
  }
  if (disk === file.content) return;
  const diskHash = await sha256Hex(disk);
  // Unchanged since load, or changed only by our own previous save: safe to
  // overwrite.
  if (diskHash === file.baseHash || diskHash === lastWritten(file.path)) return;
  let sidecarRel: string;
  try {
    sidecarRel = suffixWithConflict(file.relPath, Date.now());
  } catch (e) {
    recordError("save-conflict", `could not derive conflict path for ${file.relPath}`, e);
    return;
  }
  try {
    await ipc.writeProjectTextFile(p.rootPath, sidecarRel, disk);
    notifyError(
      t("Overwrote newer changes on disk"),
      t(
        '"{file}" had changed on disk since you opened it. The newer version was preserved as "{copy}".',
        { file: file.relPath, copy: sidecarRel },
      ),
    );
  } catch (e) {
    // Preserving the other copy failed — record it, but don't block the save;
    // the buffer content is what the user explicitly asked to persist.
    recordError("save-conflict", `failed to preserve disk copy of ${file.relPath}`, e);
  }
}

// ----- Open files and the disk ---------------------------------------------

// Lowercased because cloud providers and Windows disagree on case. A false
// match costs one extra comparison with the disk.
const comparablePath = (path: string): string =>
  path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * Bring open tabs in line with files that were replaced on disk. The watcher
 * calls this for every change, whoever made it, but only a moment later. Code in
 * this app that replaces files itself (a git or cloud pull) calls it right away:
 * until then a tab has the old text, and the next keystroke saves that over the
 * new one. `relPaths` limits the check to those files.
 *
 * A tab without edits takes the new text. A tab with edits keeps them, stops
 * saving on its own, and asks which version to keep. A tab whose file is gone
 * keeps its text and says so. Does nothing when `rootPath` is not the open
 * project.
 */
export async function reconcileOpenFilesWithDisk(
  rootPath: string,
  relPaths?: string[],
): Promise<void> {
  const p = project();
  if (!p || comparablePath(p.rootPath) !== comparablePath(rootPath)) return;
  const named = relPaths && new Set(relPaths.map(comparablePath));
  await Promise.all(
    openFiles()
      .filter((f) => !named || named.has(comparablePath(f.relPath)))
      .map((f) => queueOnFile(f.path, () => reconcileTab(p, f, !!named))),
  );
}

async function reconcileTab(p: Project, tab: OpenFile, named: boolean): Promise<void> {
  // Looked up again after every wait: the user can type, rename or leave.
  const live = (): OpenFile | undefined =>
    project()?.rootPath === p.rootPath
      ? openFiles().find((f) => f.tabId === tab.tabId && f.path === tab.path)
      : undefined;
  if (!live()) return;

  let disk: string;
  try {
    disk = await ipc.readProjectTextFile(p.rootPath, tab.relPath);
  } catch (e) {
    // Only "no such file or folder" means it is gone; the words around the code
    // are translated by the system. A locked file says nothing about its text.
    const gone = /\(os error [23]\)/.test(ipcErrorText(e));
    if (!gone) {
      recordError("reconcile", `could not read ${tab.relPath} again`, e);
    } else {
      await holdForDecision(p, live(), "deleted");
    }
    return;
  }
  const diskHash = await sha256Hex(disk);
  const file = live();
  if (!file) return;

  // The same text with other line endings is not a conflict either way: the tab
  // takes the endings the file has now.
  if (toLF(disk) === toLF(file.content) || !file.dirty) {
    adoptDiskContent(file.path, disk, diskHash, { inPlace: true });
  } else if (file.baseHash ? diskHash === file.baseHash : !named) {
    // Ordinary unsaved edits: the disk still holds what they started from.
    markDiskConflict(file.tabId, undefined);
  } else {
    await holdForDecision(p, file, "changed");
  }
}

async function holdForDecision(
  p: Project,
  file: OpenFile | undefined,
  kind: "changed" | "deleted",
): Promise<void> {
  if (!file || file.diskConflict === kind) return;
  markDiskConflict(file.tabId, kind);
  // Sync asks about both versions already, and a second question about the same
  // file would offer an answer that settles only half of it.
  if (!hasSyncConflict(p.rootPath, file.relPath)) {
    askAboutDiskConflict({ ...file, diskConflict: kind });
  }
  // The buffer is now the only copy of this text. A snapshot from before the
  // file changed would not do: recovery drops one that is older than its file.
  try {
    await ipc.writeSnapshot(p.rootPath, file.relPath, file.content);
  } catch (e) {
    recordError("reconcile", `snapshot of ${file.relPath} failed`, e);
  }
}

/**
 * Offer the choice for a tab with a `diskConflict`. Stays on screen until the
 * file is settled, by these buttons or in any other way.
 */
export function askAboutDiskConflict(file: OpenFile): void {
  const p = project();
  if (!p || !file.diskConflict) return;
  if (hasSyncConflict(p.rootPath, file.relPath)) {
    setSyncDialog("conflicts");
    return;
  }
  const live = (): OpenFile | undefined =>
    openFiles().find((f) => f.tabId === file.tabId && f.diskConflict === file.diskConflict);
  const keep = (): void => {
    const f = live();
    if (!f) return;
    void saveOpenFile(p, f).catch((e) =>
      notifyError(t("Couldn't save \"{file}\"", { file: f.relPath }), describeIpcError(e)),
    );
  };
  const reload = (): void => {
    const f = live();
    if (!f) return;
    void queueOnFile(f.path, async () => {
      const disk = await ipc.readProjectTextFile(p.rootPath, f.relPath);
      adoptDiskContent(f.path, disk, await sha256Hex(disk), { inPlace: true });
      await ipc.clearSnapshot(p.rootPath, f.relPath);
    }).catch((e) =>
      notifyError(t("Couldn't reload \"{file}\"", { file: f.relPath }), describeIpcError(e)),
    );
  };
  if (file.diskConflict === "deleted") {
    notifyChoice(
      t('"{file}" was deleted on disk', { file: file.relPath }),
      t(
        "The tab still has its text, but there is no file behind it. Save it again, or close the tab to let it go.",
      ),
      [{ label: t("Save it again"), run: keep }],
      () => !live(),
    );
  } else {
    notifyChoice(
      t('"{file}" changed on disk', { file: file.relPath }),
      t(
        "This tab has edits that are not saved. Reload to use the version on disk and lose those edits. Keep mine saves your version and puts the other one beside it as a .conflict copy.",
      ),
      [
        { label: t("Reload##a file from the disk"), run: reload },
        { label: t("Keep mine"), run: keep },
      ],
      () => !live(),
    );
  }
}

/**
 * Close `tabs`, asking once when any of them has unsaved text. `confirm` shows
 * the question and resolves to true when the user wants to discard.
 */
export async function closeTabs(
  tabs: OpenFile[],
  question: string,
  confirm: (question: string) => Promise<boolean>,
): Promise<void> {
  // While the question is up, autosave must not answer it by saving.
  const release = holdAutosave();
  try {
    if (tabs.some((f) => f.dirty) && !(await confirm(question))) return;
    for (const { tabId } of tabs) {
      const index = openFiles().findIndex((f) => f.tabId === tabId);
      if (index < 0) continue;
      const file = openFiles()[index];
      if (file.dirty) inBackground(discardOpenFile(file.path));
      else closeFile(index);
    }
  } finally {
    release();
  }
}

/** Close a tab and throw its unsaved text away, recovery copy included. */
export async function discardOpenFile(path: string): Promise<void> {
  const p = project();
  const file = openFiles().find((f) => f.path === path);
  if (!p || file?.tabId === undefined) return;
  discardTab(file.tabId);
  await dropSnapshot(p.rootPath, file.relPath, path);
}

// Queued, so it also removes the copy a save already in line may leave behind.
async function dropSnapshot(root: string, relPath: string, path: string): Promise<void> {
  try {
    await queueOnFile(path, () => ipc.clearSnapshot(root, relPath));
  } catch (e) {
    recordError("discard", `could not clear the snapshot of ${relPath}`, e);
  }
}

/**
 * Move a file or folder to the trash and close its tabs. Neither autosave nor
 * the recovery prompt may bring the text back afterwards: a snapshot whose file
 * is missing is exactly what recovery offers to restore.
 */
export async function deletePathAndCloseTabs(p: Project, relPath: string): Promise<void> {
  const under = (rel: string): boolean =>
    rel === relPath || rel.startsWith(`${relPath}/`);
  const release = holdAutosave();
  try {
    const tabs = openFiles().filter((f) => under(f.relPath));
    // A save already under way would recreate the file right after the delete.
    await Promise.all(tabs.map((f) => queueOnFile(f.path, async () => {})));
    await ipc.deleteProjectPath(p.rootPath, relPath);
    await Promise.all(tabs.map((f) => discardOpenFile(f.path)));
    try {
      // Files without a tab can still have a copy from an earlier session.
      for (const snapshot of await ipc.listOrphanSnapshots(p.rootPath)) {
        if (under(snapshot.relPath)) {
          await ipc.clearSnapshot(p.rootPath, snapshot.relPath);
        }
      }
    } catch (e) {
      recordError("discard", `could not clear the snapshots of ${relPath}`, e);
    }
  } finally {
    release();
  }
}

// Contract signal for the compile-loop UI (PdfViewer cancel button, elapsed
// pill, stale-preview hint). `compileStartedAt` is epoch ms while a compile
// runs and null once it settles.
const [compileStartedAt, setCompileStartedAtInternal] = createSignal<number | null>(null);
export { compileStartedAt };

/**
 * Kill the in-flight compile's process tree. Safe no-op when idle. The
 * running `compileActiveProject` attempt observes the cancellation as its
 * IPC rejecting with the stable marker and returns the UI to idle itself.
 */
export async function cancelActiveCompile(): Promise<void> {
  if (compileState() !== "compiling") return;
  try {
    await cancelCompile();
  } catch (e) {
    recordError("compile-cancel", "compile_cancel IPC threw", e);
  }
}

/**
 * Surface a failed compile when no console surface can show it: in focus mode
 * the bottom drawer is hidden chrome, and in editor-only layout the preview
 * pane (home of the pdf-tab console) doesn't render — either way the only
 * feedback would be a status pill that focus mode also unmounts. The toast's
 * action restores a visible console and routes through the same logs-tab
 * intent the status-bar indicators use.
 */
function notifyCompileFailureIfHidden(errorCount: number): void {
  // Its bar shows the number of errors at all times.
  if (isTabletLayout()) return;
  // Every layout where the console cannot currently paint: focus mode hides
  // the drawer; editor-only layout unmounts the preview pane (home of the
  // pdf-tab console) — as does a DETACHED preview, whose window is PDF-only;
  // tablet renders one pane at a time (drawer lives in the closed LogsSheet).
  // Tier semantics: only the ONE-pane tier hosts the drawer in a LogsSheet;
  // the two-pane tier (800-1023px) always renders the preview pane (pdf-tab
  // console works like desktop) and mounts the bottom drawer like desktop.
  const onePane = onePaneAtATime();
  const pdfTabHidden =
    consolePosition() === "pdf-tab" &&
    (editorLayout() === "editor" ||
      previewDetached() ||
      (onePane && activePane() !== "preview"));
  const drawerHidden =
    consolePosition() === "drawer" && (focusMode() || onePane);
  if (!pdfTabHidden && !drawerHidden) return;
  if (onePane) {
    // The sheet hosts the drawer on the single-pane tier regardless of
    // console position; auto-open it the way the desktop drawer reveals
    // itself. Skip the toast — the now-visible console IS the notification.
    setLogsSheetOpen(true);
    queueMicrotask(() => requestLogsTab("errors"));
    return;
  }
  const summary =
    errorCount > 0
      ? tn(
          errorCount,
          "{n} error. Open the log to jump to them.",
          "{n} errors. Open the log to jump to them.",
        )
      : t("The build failed. Open the log for details.");
  notifyError(t("Compile failed"), summary, {
    label: t("View errors"),
    run: () => {
      if (focusMode()) setFocusMode(false);
      if (logsAreSheet()) {
        setLogsSheetOpen(true);
        queueMicrotask(() => requestLogsTab("errors"));
        return;
      }
      if (consolePosition() === "pdf-tab") {
        // The console needs an attached preview pane to land in ("editor"
        // layout only exists on the three tier; two always shows preview).
        if (previewDetached()) setPreviewDetached(false);
        if (editorLayout() === "editor") setEditorLayout("split");
        showConsoleForErrors();
      } else {
        requestLogsTab("errors");
      }
    },
  });
}

/**
 * Inverse-search the current PDF viewport top to a source (relPath, line) and
 * stash it as the pending scroll anchor. Called at compile start so the reader's
 * position is captured against the OLD PDF before the recompile replaces it.
 */
function captureScrollAnchor(isCurrent: () => boolean): void {
  // Drop any anchor left by a prior compile (a no-op or failed build never
  // reloads, so its anchor is never consumed) — only THIS compile's anchor may
  // apply to the reload it produces.
  clearScrollAnchor();
  const top = pdfViewportTop();
  if (!top || !lastResult()?.outputPath) return;
  // x at the left text margin (~72pt = 1in) so the anchor is the line whose
  // text sits at the top-left of the viewport.
  void resolveInverse(top.page, 72, top.y)
    .then((src) => {
      if (src && isCurrent()) requestScrollAnchor(src.relPath, src.line);
    })
    .catch(() => {
      /* best-effort; the raw scrollTop restore remains the fallback */
    });
}

/**
 * The compile in progress. `missedText` is set when a file is saved after the
 * run started; `again` asks for one more run, without which the preview stays
 * one edit behind until the user types again. One object per run, because a run
 * of the previous project can still be finishing next to this one.
 */
let compileRun: { missedText: boolean; again: boolean } | null = null;

/** Compile what is on disk, now or right after the running compile. */
function compileSavedText(): void {
  if (compileState() !== "compiling") inBackground(compileActiveProject());
  else if (compileRun?.missedText) compileRun.again = true;
}

/**
 * Orchestrates the full compile path: save-if-dirty, kick the adapter,
 * record results, push diagnostics into the store, and bump the PDF
 * version so the preview pane re-renders. Errors are reported via
 * telemetry — callers don't need to wrap in try/catch.
 */
export async function compileActiveProject(opts?: {
  includeOnly?: string[];
}): Promise<void> {
  const p = project();
  if (!p) return;
  const adapter = adapterFor(p);
  // Guard against a second compile racing the first (Mod+Enter has no
  // disabled-state the way the Recompile button does); two latexmk runs in
  // one directory fight over aux files and corrupt the output.
  if (compileState() === "compiling") return;

  // adapter.compile is a long IPC await; the user can switch projects before
  // it resolves. Stamp the request with the active project's root and drop
  // the result if the project changed underneath us, so a stale compile can't
  // paint project A's PDF/status/diagnostics into project B. The id covers the
  // way back to A, where the root matches but a newer attempt may be running.
  const compileRoot = p.rootPath;
  const compileId = beginCompileAttempt();
  const isCurrent = () =>
    project()?.rootPath === compileRoot && currentCompileId() === compileId;

  const run = { missedText: false, again: false };
  compileRun = run;
  setCompileState("compiling");
  setCompileStartedAtInternal(Date.now());
  perfMark("compile");
  // Live log: Rust's LogSink streams compiler output over compile:log while
  // the build runs. Subscribe in parallel (not awaited before the compile, so
  // the compile isn't gated on the listener attaching) and always unlisten in
  // finally — one compile at a time by the compiling guard above. The save +
  // subprocess-spawn latency is orders of magnitude longer than the listener
  // attach, so the first chunks are caught in practice.
  clearLiveLog();
  const logListener = listen<string>("compile:log", (ev) => {
    if (isCurrent()) appendLiveLog(ev.payload);
  });
  // SyncTeX scroll content anchor: inverse-search the current viewport top to
  // the source line the reader is looking at, so the recompile can restore
  // that line's position (not a raw pixel offset) after the page count shifts.
  // Fire-and-forget in parallel with the build; it reads the OLD PDF (still on
  // disk — latexmk doesn't overwrite it until near the end) and lands well
  // before the compile finishes. Skipped when SyncTeX is unavailable
  // (resolveInverse returns null → no anchor → raw restore).
  captureScrollAnchor(isCurrent);
  try {
    // Inside the try so a failed save surfaces as a compile error in the
    // Issues tab instead of an unhandled rejection.
    await saveAllDirtyFiles({ undecided: "skip" });
    // Stop clicked during the save phase (or a shell-escape trust prompt the
    // adapter is about to raise) lands before Rust ever registers the id —
    // honor it here instead of starting the subprocess it meant to prevent.
    if (wasCancelledEarly(compileId)) throw COMPILE_CANCELLED;
    // Everything saved up to here is part of this run.
    run.missedText = run.again = false;
    const result = await adapter.compile(p, opts);
    if (!isCurrent()) return;
    // Typst can say where a source line is only once it has compiled, so the
    // first good build is news to the preview even when it made the same bytes.
    const before = lastResult();
    const firstBuild = !before?.ok || before.seeded === true;
    // A failed build has no PDF of its own, and the preview keeps the last one.
    setLastResult(result.ok ? result : { ...result, outputPath: before?.outputPath });
    setCompileState(result.ok ? "ok" : "error");
    if (result.ok && result.outputPath && (!result.pdfUnchanged || firstBuild)) {
      perfMark("pdf-reload");
      bumpPdfVersion();
    } else if (result.ok && result.outputPath) {
      // No-op recompile: the PDF on disk is byte-identical, so skip the viewer
      // reload entirely (the on-screen render is already current).
      perfDiscard("compile");
    } else {
      perfDiscard("compile");
      recordError(
        "compile-failed",
        `${p.format} compile exited non-zero`,
        result.log.slice(-2000),
      );
      notifyCompileFailureIfHidden(
        result.diagnostics.filter((d) => d.severity === "error").length,
      );
    }
  } catch (e) {
    perfDiscard("compile");
    if (!isCurrent()) return;
    // A user-initiated cancel is a return to idle, not an error: no
    // diagnostics, no drawer auto-open, just a quiet confirmation. A warning
    // about what the document did until then can follow the marker.
    let failure = ipcErrorText(e);
    if (failure.startsWith(COMPILE_CANCELLED)) {
      run.again = false;
      notifyInfo(t("Compile stopped"));
      failure = failure.slice(COMPILE_CANCELLED.length).trim();
      if (!failure) {
        setCompileState("idle");
        return;
      }
    }
    setLastResult({
      ok: false,
      outputPath: lastResult()?.outputPath,
      diagnostics: [
        {
          severity: "error",
          message: describeIpcError(failure),
          file: p.rootFile,
          line: 1,
          source: "compile",
        },
      ],
      log: failure,
      durationMs: 0,
    });
    setCompileState("error");
    recordError("compile-failed", "compile threw before producing a result", e);
    notifyCompileFailureIfHidden(1);
  } finally {
    // Settle bookkeeping runs on every path — including the stale-project
    // early returns — so the elapsed pill and cancel handle can't leak.
    void logListener.then((un) => un()).catch(() => {});
    if (currentCompileId() === compileId) setCompileStartedAtInternal(null);
    // Asked before the attempt ends, because that is what makes it current.
    const again = run.again && isCurrent();
    endCompileAttempt(compileId);
    if (compileRun === run) compileRun = null;
    if (again) inBackground(compileActiveProject());
  }
}

/**
 * Mod+S action: save every dirty buffer, then compile. Saving first (rather
 * than relying on compile's internal save) guarantees Ctrl+S during an active
 * compile still persists, and the text it saved is compiled once that run ends.
 * No double-compile: `saveAllDirtyFiles` never triggers auto-compile (only the
 * per-file save path does), so compile fires exactly once here.
 */
export async function saveAndCompileActiveProject(): Promise<void> {
  await saveAllDirtyFiles({ undecided: "settle-active" });
  compileSavedText();
}

/** Delete what the next build makes again, which is what a build that is stuck
 *  on a stale auxiliary file needs. The PDF stays. */
export async function cleanAuxiliaryFiles(): Promise<void> {
  const p = project();
  if (!p) return;
  try {
    const removed = await ipc.compileClean(p);
    if (isTauriMobile()) {
      const { forgetGeneratedFiles } = await import("~/providers/compile/texlive-wasm-provider");
      forgetGeneratedFiles();
    }
    notifySuccess(
      t("Auxiliary files cleaned"),
      removed === 0
        ? t("Nothing to remove. The build directory was already clean.")
        : tn(
            removed,
            "Removed {n} build file. Compile again for a fresh build.",
            "Removed {n} build files. Compile again for a fresh build.",
          ),
    );
  } catch (e) {
    notifyError(t("Couldn't clean build files"), describeIpcError(e));
  }
}

// ----- Global actions ------------------------------------------------------

export const openPalette = (): void => {
  setPaletteOpen(true);
};
export const closePalette = (): void => {
  setPaletteOpen(false);
};
export const toggleCommandPalette = (): void => {
  togglePalette();
};

/**
 * Opens the New Project dialog. If the user isn't on the Projects screen
 * yet, we route them there first — the dialog is owned by ProjectsScreen,
 * which reads `requestNewProject` and opens its dialog on mount or when
 * the flag flips.
 */
export const openNewProjectDialog = (): void => {
  setRequestNewProject(true);
  navigateTo("/projects");
};

/**
 * Open Settings, optionally at a section or a setting, and remember the way back. The
 * route is read from the location, not from project(): that one stays set after
 * leaving the editor for the library. The query names the project, so it is
 * part of the route.
 */
export const openSettings = (target?: SectionId | SettingId): void => {
  if (target) setSettingsSectionIntent(target);
  const { pathname, search } = window.location;
  if (pathname === "/settings") return;
  setPreviousRoute(pathname + search);
  navigateTo("/settings");
};

// ----- SyncTeX actions -----------------------------------------------------

/**
 * Forward search: cursor in editor → PDF location. Requires:
 *   - A compiled PDF (`lastResult.outputPath`)
 *   - The active file is part of the open project
 *   - SyncTeX data from the active compile engine
 *
 * The user-visible feedback is the PdfViewer's pulse-ribbon highlight at
 * the target Y. We silently no-op (rather than erroring loudly) when any
 * precondition fails — Mod+J on an un-compiled doc is a common slip.
 */
export async function syncForwardFromCursor(): Promise<void> {
  const p = project();
  if (!p) return;
  const file = activeFile();
  if (!file) return;
  const result = lastResult();
  if (!result?.outputPath) return;
  const line = currentCursorLine();
  if (!line) return;

  if (p.format === "typst") {
    const at = await typstForwardAt(p, file.relPath, line);
    if (at) requestPdfScroll(at.page, at.y);
    return;
  }

  try {
    const loc = await ipc.synctexForward({
      projectRoot: p.rootPath,
      pdfPath: result.outputPath,
      sourceFile: file.relPath,
      line,
    });
    if (loc) {
      requestPdfScroll(loc.page, loc.y);
    }
  } catch (e) {
    recordError("synctex-forward", "synctex_forward IPC threw", e);
  }
}

/** Typst answers from the compiled document in memory, not a SyncTeX file. */
async function typstForwardAt(
  p: Project,
  relPath: string,
  line: number,
): Promise<{ page: number; x: number; y: number } | null> {
  try {
    return await ipc.typstForward(p.rootPath, relPath, line);
  } catch (e) {
    recordError("typst-forward", "typst_forward IPC threw", e);
    return null;
  }
}

/**
 * Inverse-search lookup ONLY (no navigation): PDF (page, x, y) → source
 * (relPath, line), or null. Split out so the PDF selection chip can anchor a
 * new thread to the clicked source line without also moving the editor cursor.
 */
export async function resolveInverse(
  pageNum: number,
  x: number,
  y: number,
): Promise<{ relPath: string; line: number } | null> {
  const p = project();
  if (!p) return null;
  const result = lastResult();
  if (!result?.outputPath) return null;

  if (p.format === "typst") {
    try {
      const at = await ipc.typstInverse(p.rootPath, pageNum, x, y);
      return at ? { relPath: at.file, line: at.line } : null;
    } catch (e) {
      recordError("typst-inverse", "typst_inverse IPC threw", e);
      return null;
    }
  }

  try {
    const loc = await ipc.synctexInverse({
      projectRoot: p.rootPath,
      pdfPath: result.outputPath,
      page: pageNum,
      x,
      y,
    });
    if (!loc) return null;
    const relPath = pathRelativeToProjectRoot(p.rootPath, loc.file);
    return relPath ? { relPath, line: loc.line } : null;
  } catch (e) {
    recordError("synctex-inverse", "synctex_inverse IPC threw", e);
    return null;
  }
}

/**
 * Forward-search lookup ONLY (no scroll): source (relPath, line) → PDF
 * (page, y in points), or null. The annotation mapper (E10c) uses this to place
 * review/TODO highlights; the cursor forward-search still scrolls via
 * `syncForwardFromCursor`.
 */
export async function resolveForward(
  p: Project,
  outputPath: string,
  relPath: string,
  line: number,
): Promise<{
  page: number;
  /** Only where the engine answers with a point instead of a box. */
  x?: number;
  y: number;
  box: { left: number; top: number; width: number; height: number } | null;
} | null> {
  if (p.format === "typst") {
    const at = await typstForwardAt(p, relPath, line);
    return at ? { page: at.page, x: at.x, y: at.y, box: null } : null;
  }
  try {
    const loc = await ipc.synctexForward({
      projectRoot: p.rootPath,
      pdfPath: outputPath,
      sourceFile: relPath,
      line,
    });
    if (!loc) return null;
    // CLI h/v are the enclosing hbox's left/bottom in top-origin pt, so the
    // box top is v minus its height. width 0 means synctex reported no box.
    return {
      page: loc.page,
      y: loc.y,
      box:
        loc.width > 0
          ? { left: loc.h, top: loc.v - loc.height, width: loc.width, height: loc.height }
          : null,
    };
  } catch (e) {
    recordError("synctex-forward", "synctex_forward IPC threw", e);
    return null;
  }
}

/**
 * Inverse search: PDF click → cursor in source. Routes through the goto-source
 * intent signal so EditorScreen can open the file if needed.
 */
export async function syncInverseFromPdfClick(
  pageNum: number,
  x: number,
  y: number,
  selectedText?: string,
): Promise<void> {
  const loc = await resolveInverse(pageNum, x, y);
  if (!loc) return;
  if (selectedText) {
    const p = project();
    const content = p ? await readProjectSource(p, loc.relPath) : null;
    const match =
      content !== null
        ? matchSelectionToSource(content, loc.line, selectedText)
        : null;
    if (match) {
      requestGotoSource(loc.relPath, loc.line, {
        from: match.fromOffset,
        to: match.toOffset,
      });
      return;
    }
  }
  requestGotoSource(loc.relPath, loc.line);
}

/**
 * Source text for a project file — live buffer preferred (its offsets match the
 * review store), disk fallback; null if unreadable. Shared by the annotation
 * mapper and PDF-selection thread creation.
 */
export async function readProjectSource(p: Project, rel: string): Promise<string | null> {
  // Both branches can carry CRLF (disk reads always; a buffer until its first
  // CM6 round-trip) while review offsets are LF-space — normalize here so no
  // caller maps offsets over disk-flavored text.
  const buf = openFiles().find((f) => f.relPath === rel);
  if (buf) return toLF(buf.content);
  try {
    return toLF(await ipc.readProjectTextFile(p.rootPath, rel));
  } catch {
    return null;
  }
}

/**
 * Create a review/TODO thread from a PDF text selection (E10b/E11). SyncTeX
 * inverse resolves the coarse source line; the fuzzy word matcher narrows to the
 * selected words, falling back to the whole line. Opens the review panel
 * targeted at the new thread. Shared by the in-pane viewer and the detached
 * preview window's bridge.
 */
export async function createThreadFromPdfSelection(input: CreateThreadInput): Promise<void> {
  const p = project();
  if (!p) return;
  const loc = await resolveInverse(input.page, input.x, input.y);
  if (!loc) {
    notifyError(
      t("Couldn't anchor the comment"),
      t("SyncTeX couldn't map that selection to source. Recompile with SyncTeX enabled."),
    );
    return;
  }
  const content = await readProjectSource(p, loc.relPath);
  if (content === null) {
    notifyError(
      t("Couldn't anchor the comment"),
      t("Could not read {file}.", { file: loc.relPath }),
    );
    return;
  }
  const match = matchSelectionToSource(content, loc.line, input.selectedText);
  const range = match
    ? { from: match.fromOffset, to: match.toOffset }
    : lineRange(content, loc.line);
  const anchorText = content.slice(range.from, range.to).trim() || input.selectedText;
  const thread = createThread(
    loc.relPath,
    range.from,
    range.to,
    anchorText,
    localAuthor(),
    input.body,
    input.kind,
  );
  addThread(thread);
  requestReviewPanelIntent(thread.id, input.kind === "todo" ? "todo" : "review");
}

/**
 * Chapter-draft compile: typeset only the active `.tex` file's include target,
 * reusing the full build's `.aux` set (fast redraws of one chapter in a big
 * book). The active file's project-relative path minus `.tex` is the include
 * stem; refuses the root file itself (drafting the whole document is a normal
 * compile) and non-`.tex` files.
 */
export async function draftActiveChapter(): Promise<void> {
  const p = project();
  const f = activeFile();
  if (!p || !f) return;
  if (!f.relPath.endsWith(".tex") || f.relPath === p.rootFile) {
    await compileActiveProject();
    return;
  }
  const stem = f.relPath.replace(/\.tex$/, "");
  await compileActiveProject({ includeOnly: [stem] });
}

// Inject the orchestration into the compile-runner leaf so adapter build/sync
// commands can trigger it without importing this module (see compile-runner.ts).
setCompileRunners({
  compile: compileActiveProject,
  syncForward: syncForwardFromCursor,
  draftChapter: draftActiveChapter,
});
