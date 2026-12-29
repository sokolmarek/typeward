import { batch, createMemo, createRoot, createSignal, untrack } from "solid-js";
import type { Setter } from "solid-js";
import type { CompileResult, Diagnostic, Project } from "~/adapters/types";
import { perfDiscard, perfMark } from "~/lib/perf-marks";

export interface OpenFile {
  /** Absolute path. */
  path: string;
  /** Path relative to project.rootPath. */
  relPath: string;
  content: string;
  dirty: boolean;
  /**
   * SHA-256 of the on-disk content this buffer was loaded from (and updated on
   * every successful save). The save path compares the live disk hash against
   * this to detect that the file changed underneath the buffer — e.g. a cloud
   * pull applied a collaborator's edit — so a save can preserve the other copy
   * instead of silently reverting it. Undefined for buffers whose disk origin
   * is unknown (conflict-inspection tabs), which skip the guard.
   */
  baseHash?: string;
  /**
   * Bumped whenever `adoptDiskContent` replaces this buffer's content outside
   * CodeMirror (history restore, sync conflict resolution). `EditorPool` folds
   * it into the editor key, so the mounted editor for the active tab remounts
   * on the adopted content instead of keeping its stale doc — which one
   * keystroke plus autosave would otherwise write back over the new state.
   */
  adoptGeneration?: number;
  /**
   * Assigned when the tab opens and kept when its file is renamed. `OpenFile`
   * objects are immutable snapshots, so this is how work that ran later finds
   * the tab its snapshot came from, and tells a rename from a close.
   */
  tabId?: number;
  /**
   * Set while the file on disk no longer matches what this buffer was edited
   * from and the user has not said which one to keep. Only an explicit save may
   * write the buffer then: autosave would otherwise decide for them.
   */
  diskConflict?: "changed" | "deleted";
  /** Why the last save of this buffer failed. The next good save clears it. */
  saveError?: string;
}

let _tabSeq = 0;
const withTabId = (file: OpenFile): OpenFile => ({ ...file, tabId: ++_tabSeq });

// Tabs closed with "discard". A plain close still flushes the pending edit, so
// without this record the text the user threw away would be written after all.
const discardedTabs = new Set<number>();

/**
 * Forward-search target: the PdfViewer scrolls to (page, y) and pulses a
 * highlight. Each request bumps `generation` so two consecutive jumps to
 * the same location both trigger the effect (Solid would otherwise dedupe).
 */
export interface PdfScrollTarget {
  /** 1-based page index. */
  page: number;
  /** PDF points from the top of that page. */
  y: number;
  /** Strictly-increasing request id. */
  generation: number;
}

/**
 * "Please open <file> and put the cursor at <line>". EditorScreen takes it once
 * the project it names is open and its tabs are loaded, then clears it.
 */
export interface GotoSourceIntent {
  /** The project the file belongs to. Opening any other project drops the request. */
  rootPath: string;
  /** Path relative to `rootPath`. */
  relPath: string;
  /** 1-based, or null to show the file and leave its cursor alone. */
  line: number | null;
  /** When set, select these 0-based document offsets instead of the line. */
  range?: { from: number; to: number };
  /** The problem that is shown. Its mark moved with the edits made since. */
  problem?: Diagnostic;
}

const [project, setProject] = createSignal<Project | null>(null);
const [openFiles, setOpenFiles] = createSignal<OpenFile[]>([]);
const [activeIndex, setActiveIndexRaw] = createSignal<number>(-1);
// Every tab activation lands on this setter (tab strip, cycling, tree
// activation, close reindex), so it is the one place the tab-switch perf mark
// can cover them all — stamped BEFORE the write because the keyed editor
// remount runs synchronously inside it and the measure fires from onReady.
const setActiveIndex: Setter<number> = ((arg?: number | ((p: number) => number)) => {
  const prev = untrack(activeIndex);
  const next = typeof arg === "function" ? arg(prev) : (arg as number);
  if (next !== prev && next >= 0 && prev >= 0) perfMark("tab-switch");
  return setActiveIndexRaw(next);
}) as Setter<number>;
const [compileState, setCompileState] = createSignal<
  "idle" | "compiling" | "ok" | "error"
>("idle");
const [lastResult, setLastResult] = createSignal<CompileResult | null>(null);
// Compiler output streamed live while a build runs (Rust LogSink chunks over
// the compile:log event). Bounded: keep the newest window; the FULL log
// arrives with the CompileResult, this only feeds the in-flight view.
const LIVE_LOG_CAP = 2 * 1024 * 1024;
const [liveLog, setLiveLog] = createSignal("");
/** The running build has begun to download packages, which can take minutes. */
const [downloadingPackages, setDownloadingPackages] = createSignal(false);
function appendLiveLog(chunk: string): void {
  // Tectonic writes "note: downloading amsmath.sty", the built-in Typst compiler
  // "Downloading @preview/cetz:0.3.1".
  if (/^(?:note: )?downloading /im.test(chunk)) setDownloadingPackages(true);
  setLiveLog((cur) => {
    const next = cur + chunk;
    return next.length > LIVE_LOG_CAP ? next.slice(next.length - LIVE_LOG_CAP) : next;
  });
}
function clearLiveLog(): void {
  setLiveLog("");
  setDownloadingPackages(false);
}
const [pdfVersion, bumpPdfVersion] = (() => {
  const [v, set] = createSignal(0);
  return [v, () => set((n) => n + 1)];
})();
const [pdfScrollTarget, setPdfScrollTargetInternal] =
  createSignal<PdfScrollTarget | null>(null);
const [gotoSourceIntent, setGotoSourceIntent] =
  createSignal<GotoSourceIntent | null>(null);
let _scrollGen = 0;

export const requestPdfScroll = (page: number, y: number): void => {
  _scrollGen++;
  setPdfScrollTargetInternal({ page, y, generation: _scrollGen });
};

// --- SyncTeX scroll content anchor ----------------------------------------
// The source line at the top of the PDF viewport, so a page-count-changing
// recompile can restore the READING POSITION (the same source line stays at
// the top) instead of a raw pixel offset. The PdfViewer keeps `pdfViewportTop`
// current on scroll (page + y in PDF points); at compile start the compile
// flow inverse-searches it to a source (relPath, line) and stores it as
// `pendingScrollAnchor`, which the PdfViewer forward-resolves after the reload.

/** Current viewport-top position in the PDF (page + PDF-point y), or null. */
const [pdfViewportTop, setPdfViewportTop] = createSignal<{ page: number; y: number } | null>(null);

export interface ScrollAnchor {
  relPath: string;
  line: number;
  generation: number;
}
const [pendingScrollAnchor, setPendingScrollAnchorInternal] =
  createSignal<ScrollAnchor | null>(null);
let _anchorGen = 0;

/** Record the source line to restore the viewport to after the next reload. */
export const requestScrollAnchor = (relPath: string, line: number): void => {
  _anchorGen++;
  setPendingScrollAnchorInternal({ relPath, line, generation: _anchorGen });
};
/** Read + clear the pending anchor (the PdfViewer consumes it once). */
export const consumeScrollAnchor = (): ScrollAnchor | null => {
  const a = pendingScrollAnchor();
  if (a) setPendingScrollAnchorInternal(null);
  return a;
};
export const clearScrollAnchor = (): void => {
  setPendingScrollAnchorInternal(null);
};

/** Jump to a place in the open project. */
export const requestGotoSource = (
  relPath: string,
  line: number,
  range?: { from: number; to: number },
): void => {
  const rootPath = project()?.rootPath;
  if (rootPath) setGotoSourceIntent({ rootPath, relPath, line, range });
};

/** Go to what the last build complains about. */
export const requestGotoProblem = (problem: Diagnostic): void => {
  const rootPath = project()?.rootPath;
  if (!rootPath) return;
  setGotoSourceIntent({ rootPath, relPath: problem.file, line: problem.line, problem });
};

/** Show a file of a project that is open or about to be. */
export const requestOpenFile = (rootPath: string, relPath: string): void => {
  setGotoSourceIntent({ rootPath, relPath, line: null });
};

export const clearGotoSource = (): void => {
  setGotoSourceIntent(null);
};

// Owned by a module-level root so this page-lifetime memo isn't created in a
// stray reactive scope (which logs "computations created outside a createRoot
// or render will never be disposed" at boot). The root is intentionally never
// disposed — this store lives for the app's lifetime.
const activeFile = createRoot(() =>
  createMemo<OpenFile | null>(() => {
    const i = activeIndex();
    const files = openFiles();
    return i >= 0 && i < files.length ? files[i] : null;
  }),
);

/** Replace the currently-active file's state (content, dirty, etc.). */
function updateActiveFile(patch: Partial<OpenFile>): void {
  const i = activeIndex();
  if (i < 0) return;
  setOpenFiles((prev) => {
    const next = prev.slice();
    next[i] = { ...next[i], ...patch };
    return next;
  });
}

/**
 * Open a file by relative path. If already open, just activate its tab.
 * Otherwise append a new tab and activate it.
 */
function openFile(file: OpenFile): void {
  if (activateFileIfOpen(file.path)) return;
  setOpenFiles((prev) => [...prev, withTabId(file)]);
  setActiveIndex(openFiles().length - 1);
}

/**
 * Activate an already-open tab by absolute path. Returns false when no tab
 * matches. Lets callers skip the disk read entirely for open files — the
 * dedupe branch of openFile discards freshly-read content anyway.
 */
function activateFileIfOpen(path: string): boolean {
  const existing = openFiles().findIndex((f) => f.path === path);
  if (existing < 0) return false;
  setActiveIndex(existing);
  return true;
}

/**
 * Activate an already-open tab by project-relative path. Quick-open uses this
 * so hopping between open files keeps cursor/scroll (a goto intent would yank
 * the caret to line 1); returns false when the file isn't open.
 */
export function activateFileByRelPath(relPath: string): boolean {
  const existing = openFiles().findIndex((f) => f.relPath === relPath);
  if (existing < 0) return false;
  setActiveIndex(existing);
  return true;
}

/** Merge `patch` into the tab with this id. No-op when it is closed. */
function patchTab(
  tabId: number | undefined,
  patch: (file: OpenFile) => Partial<OpenFile>,
): void {
  setOpenFiles((prev) => {
    const i = prev.findIndex((f) => f.tabId === tabId);
    if (i < 0) return prev;
    const changes = patch(prev[i]);
    const keys = Object.keys(changes) as (keyof OpenFile)[];
    if (keys.every((k) => prev[i][k] === changes[k])) return prev;
    const next = prev.slice();
    next[i] = { ...prev[i], ...changes };
    return next;
  });
}

/**
 * Record a successful save. The buffer turns clean only if it still holds the
 * exact content that was written: the user may have typed during the write, and
 * `dirty` must not be cleared on text the disk does not have.
 */
function markFileSaved(
  tabId: number | undefined,
  content: string,
  baseHash: string,
): void {
  patchTab(tabId, (f) => ({
    dirty: f.dirty && f.content !== content,
    baseHash,
    diskConflict: undefined,
    saveError: undefined,
  }));
}

/** Say what the disk held for a tab that was opened without looking at it. */
function setMissingBaseHash(path: string, baseHash: string): void {
  const tab = openFiles().find((f) => f.path === path);
  if (tab && !tab.baseHash) patchTab(tab.tabId, () => ({ baseHash }));
}

/** Record why a save failed, so the UI can keep saying the file is not saved. */
function markSaveFailed(tabId: number | undefined, reason: string): void {
  patchTab(tabId, () => ({ saveError: reason }));
}

/**
 * Keep this buffer but stop automatic saves until the user decides. The buffer
 * counts as unsaved even without edits, because the disk no longer has its
 * text. `undefined` lifts the conflict.
 */
function markDiskConflict(
  tabId: number | undefined,
  kind: OpenFile["diskConflict"],
): void {
  patchTab(tabId, (f) => ({ diskConflict: kind, dirty: f.dirty || !!kind }));
}

/**
 * What a save of `file` should write by the time it gets its turn: the live
 * buffer, or null when there is nothing left to write (already saved, renamed,
 * discarded). A closed tab, or one from a project the user has left, has no
 * live buffer, and the captured edit is then the only copy of the text.
 */
function pendingSave(rootPath: string, file: OpenFile): OpenFile | null {
  if (file.tabId !== undefined && discardedTabs.has(file.tabId)) return null;
  const live =
    project()?.rootPath === rootPath
      ? openFiles().find((f) => f.tabId === file.tabId)
      : undefined;
  if (!live) return file;
  return live.dirty && live.path === file.path ? live : null;
}

/** Close a tab and drop its unsaved text for good. */
function discardTab(tabId: number): void {
  discardedTabs.add(tabId);
  const i = openFiles().findIndex((f) => f.tabId === tabId);
  if (i >= 0) closeFile(i);
}

/**
 * Update an open file's buffer content by path (marking it dirty), regardless
 * of which tab is active. The editor pool keeps several files' EditorViews live
 * at once, so a background view's onChange must write to ITS OWN file — not the
 * globally-active one (which `updateActiveFile` targets). No-op if the tab was
 * closed meanwhile or the content is unchanged.
 */
function updateFileContentByPath(path: string, content: string): void {
  setOpenFiles((prev) => {
    const i = prev.findIndex((f) => f.path === path);
    if (i < 0 || prev[i].content === content) return prev;
    const next = prev.slice();
    next[i] = { ...next[i], content, dirty: true };
    return next;
  });
}

/**
 * Adopt fresh on-disk content into an already-open tab and mark it clean, so
 * the buffer matches the canonical file and a follow-up save can't resurrect
 * the discarded version. No-op if the file isn't open.
 *
 * By default `adoptGeneration` bumps when the content changed, so the tab's
 * keyed editor remounts on it: right for a history restore or a resolved sync
 * conflict, where the text is a different version. `inPlace` lets the mounted
 * editor apply the difference instead, which keeps the cursor, the scroll
 * position and the undo history: right for a pull, where the user is in the
 * middle of the same document.
 */
function adoptDiskContent(
  path: string,
  content: string,
  baseHash: string,
  opts?: { inPlace?: boolean },
): void {
  patchTab(openFiles().find((f) => f.path === path)?.tabId, (f) => {
    const remount = !opts?.inPlace && f.content !== content;
    return {
      content,
      dirty: false,
      baseHash,
      diskConflict: undefined,
      saveError: undefined,
      adoptGeneration: remount ? (f.adoptGeneration ?? 0) + 1 : f.adoptGeneration,
    };
  });
}

/**
 * Restore a snapshot's content into the editor: replace the buffer of an
 * already-open tab (marking it dirty) or open a new tab for it. Used by crash
 * recovery, where the orphaned file is frequently the root file that was
 * already opened on project load — so the target tab is usually already mounted.
 * Bump `adoptGeneration` when the content actually changed so the active tab's
 * keyed editor remounts on the recovered text; without it the already-mounted
 * CodeMirror keeps showing the stale on-disk buffer (its `value` prop is a
 * snapshot captured at mount) and the next keystroke/save would clobber the
 * recovered content with what is still displayed.
 */
function restoreFileContent(file: OpenFile): void {
  setOpenFiles((prev) => {
    const i = prev.findIndex((f) => f.path === file.path);
    if (i < 0) return [...prev, withTabId({ ...file, dirty: true })];
    const next = prev.slice();
    const gen = prev[i].adoptGeneration ?? 0;
    next[i] = {
      ...next[i],
      content: file.content,
      dirty: true,
      adoptGeneration: prev[i].content === file.content ? gen : gen + 1,
    };
    return next;
  });
  if (activeIndex() < 0) setActiveIndex(0);
}

/**
 * Rename an open tab in place: repoint its absolute + relative path while
 * preserving the buffer content, dirty flag, and baseHash. The rename moved the
 * exact bytes on disk, so baseHash stays valid. The active tab's CodeMirror
 * remounts because `EditorPool` keys it on `activeFile().path`. No-op if the
 * file isn't open (a rename from the tree on a non-open file needs no buffer
 * bookkeeping).
 */
function renameOpenFile(oldRel: string, newRel: string, newAbs: string): void {
  setOpenFiles((prev) => {
    const i = prev.findIndex((f) => f.relPath === oldRel);
    if (i < 0) return prev;
    const next = prev.slice();
    next[i] = { ...next[i], path: newAbs, relPath: newRel };
    return next;
  });
}

/**
 * Repoint every open tab under a moved/renamed directory: relPaths under
 * `oldDirRel` rebase onto `newDirRel`, and absolute paths are rebuilt from
 * `rootPath` with the same separator convention `joinProjectPath` uses to open
 * files, so tab identity survives the move. Content, dirty flag, and
 * baseHash are untouched — the move relocated the exact bytes.
 */
function remapOpenFilesUnderDir(
  oldDirRel: string,
  newDirRel: string,
  rootPath: string,
): void {
  const prefix = `${oldDirRel}/`;
  const sep = rootPath.includes("\\") ? "\\" : "/";
  const base = rootPath.endsWith(sep) ? rootPath : rootPath + sep;
  setOpenFiles((prev) =>
    prev.map((f) => {
      if (!f.relPath.startsWith(prefix)) return f;
      const newRel = newDirRel + f.relPath.slice(oldDirRel.length);
      return { ...f, relPath: newRel, path: base + newRel };
    }),
  );
}

/** Close a tab by index. Adjusts activeIndex to a sibling. */
function closeFile(index: number): void {
  // One step for observers, or the tab to the right of a closed one would be
  // the active file for a moment and get an editor built for it.
  batch(() => {
    setOpenFiles((prev) => prev.filter((_, i) => i !== index));
    const remaining = openFiles().length;
    if (remaining === 0) {
      setActiveIndex(-1);
    } else {
      const i = activeIndex();
      // If we closed the active or anything to its left, shift index left.
      if (index <= i) setActiveIndex(Math.max(0, i - 1));
      // Otherwise activeIndex still points at the same tab.
    }
  });
}

/**
 * Add the tabs a project had open last time. A file the user opened while these
 * were loading keeps the focus.
 */
function restoreTabs(files: OpenFile[], activePath: string | null): void {
  const front = untrack(activeFile)?.path ?? activePath;
  batch(() => {
    for (const file of files) openFile(file);
    const shown = front !== null && activateFileIfOpen(front);
    if (!shown && openFiles().length > 0) setActiveIndex(0);
    // Nobody waited for these activations, so they are not a tab switch to time.
    perfDiscard("tab-switch");
  });
}

/**
 * Take over changed details (name, root file, build options) of the open
 * project. The answer to a settings IPC can arrive after the user moved on, and
 * then it must not bring the old project back.
 */
function updateProject(updated: Project): void {
  if (project()?.rootPath === updated.rootPath) setProject(updated);
}

/** Reset all tabs (used when switching projects). */
function resetTabs(): void {
  setOpenFiles([]);
  setActiveIndex(-1);
}

/**
 * Clear compile status + last result on project switch. Without this a fresh
 * project renders the previous project's PDF (via `lastResult.outputPath`) and
 * shows its stale compile status/duration until its own first compile. Bumping
 * pdfVersion invalidates any cached PDF render for the now-null output path.
 */
function resetCompileState(): void {
  setCompileState("idle");
  setLastResult(null);
  clearLiveLog();
  bumpPdfVersion();
  // Positions in the old project's PDF mean nothing in the next one.
  setPdfScrollTargetInternal(null);
  setPdfViewportTop(null);
  clearScrollAnchor();
}

export {
  activateFileIfOpen,
  activeFile,
  activeIndex,
  adoptDiskContent,
  appendLiveLog,
  bumpPdfVersion,
  clearLiveLog,
  closeFile,
  compileState,
  discardTab,
  downloadingPackages,
  liveLog,
  gotoSourceIntent,
  lastResult,
  markDiskConflict,
  markFileSaved,
  markSaveFailed,
  openFile,
  openFiles,
  pdfScrollTarget,
  pdfVersion,
  pdfViewportTop,
  pendingSave,
  pendingScrollAnchor,
  project,
  setMissingBaseHash,
  setPdfViewportTop,
  remapOpenFilesUnderDir,
  renameOpenFile,
  resetCompileState,
  resetTabs,
  restoreFileContent,
  restoreTabs,
  setActiveIndex,
  setCompileState,
  setLastResult,
  setProject,
  updateActiveFile,
  updateFileContentByPath,
  updateProject,
};
