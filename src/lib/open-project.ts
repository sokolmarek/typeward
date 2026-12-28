import { batch, createEffect, createRoot, createSignal, on } from "solid-js";
import { asLspLanguage } from "~/adapters/languages";
import type { Project } from "~/adapters/types";
import {
  adapterFor,
  cancelActiveCompile,
  discardOpenFile,
  reconcileOpenFilesWithDisk,
  saveAllDirtyFiles,
} from "~/commands/actions";
import { notifyDiskChange } from "~/integrations/cloud/init";
import * as ipc from "~/ipc";
import { describeIpcError, isNotFoundError, isNotUtf8Error } from "~/lib/errors";
import { isBinaryFile } from "~/lib/file-kinds";
import { sha256Hex } from "~/lib/hash";
import { inBackground } from "~/lib/in-background";
import { joinProjectPath } from "~/lib/project-paths";
import {
  createProjectSession,
  type OpenOutcome,
  type UnsavedOutcome,
} from "~/lib/project-session";
import { readSavedTabs, writeSavedTabs } from "~/lib/saved-tabs";
import { recordError } from "~/lib/telemetry";
import { notifyError, notifyInfo } from "~/lib/toast";
import { flushPendingAiChatSaves } from "~/stores/ai-chat-store";
import {
  activateFileIfOpen,
  activeFile,
  clearGotoSource,
  compileState,
  gotoSourceIntent,
  lastResult,
  openFile,
  openFiles,
  project,
  resetCompileState,
  resetTabs,
  restoreFileContent,
  restoreTabs,
  setLastResult,
  setMissingBaseHash,
  setProject,
  type OpenFile,
} from "~/stores/editor-store";
import {
  cursorCol,
  cursorLine,
  forgetCursors,
  rememberCursor,
  rememberedCursor,
} from "~/stores/editor-view-store";
import { clearProjectIndex, loadProjectIndex } from "~/stores/index-store";
import { startSession, stopAllSessions } from "~/stores/lsp-store";
import { flushPendingReviewSave, loadThreads, resetThreads } from "~/stores/review-store";
import { resetSearch } from "~/stores/search-store";
import { editorSettings, profileLocalId } from "~/stores/settings-store";
import { resetProjectUi } from "~/stores/ui-store";
import { clearVisualPopover } from "~/stores/visual-store";
import { startWatching, stopWatching } from "~/stores/watcher-store";

/**
 * The app's one open project: `project-session.ts` supplied with the real
 * stores. It belongs to the app and not to the editor screen, so visiting
 * Settings or the library leaves the tabs, the unsaved text, the compile result
 * and the language server where they were.
 */


/** How long a killed compiler may take to end before the switch goes on. */
const COMPILE_STOP_TIMEOUT_MS = 3_000;
const SAVE_TABS_DELAY_MS = 400;

// ----- Files ----------------------------------------------------------------

/** Read a project file into a clean tab. */
async function readTab(p: Project, relPath: string): Promise<OpenFile> {
  const content = await ipc.readProjectTextFile(p.rootPath, relPath);
  return {
    path: joinProjectPath(p.rootPath, relPath),
    relPath,
    content,
    dirty: false,
    // The save path compares against this to notice that the file changed on
    // disk underneath the buffer.
    baseHash: await sha256Hex(content),
  };
}

/** The file the user is asked about because the editor cannot read its encoding. */
const [fileToConvert, setFileToConvert] = createSignal<string | null>(null);
export { fileToConvert, setFileToConvert };

/** Show a file of the open project. Resolves to whether it is in front now. */
export async function openProjectFile(relPath: string): Promise<boolean> {
  const p = project();
  if (!p) return false;
  // The file tree lists figures and other binaries, which the text read would
  // reject with a raw UTF-8 error.
  if (isBinaryFile(relPath)) {
    notifyInfo("Binary file", "This file can't be opened in the text editor.");
    return false;
  }
  if (activateFileIfOpen(joinProjectPath(p.rootPath, relPath))) return true;
  const stillHere = () => project()?.rootPath === p.rootPath;
  try {
    const file = await readTab(p, relPath);
    if (!stillHere()) return false;
    openFile(file);
    return true;
  } catch (e) {
    if (!stillHere()) return false;
    if (isNotUtf8Error(e)) setFileToConvert(relPath);
    else notifyError("Couldn't open file", describeIpcError(e));
    return false;
  }
}

/** Report a tab that could not be opened with its project. */
function reportUnreadableTab(p: Project, relPath: string, e: unknown): void {
  const convert = () => {
    if (project()?.rootPath === p.rootPath) setFileToConvert(relPath);
  };
  notifyError(
    `Couldn't open "${relPath}"`,
    `${describeIpcError(e).replace(/\.$/, "")}.`,
    isNotUtf8Error(e)
      ? { label: "Convert a copy…", run: convert }
      : undefined,
  );
}

// ----- Tabs of the last session ---------------------------------------------

/** False while the tabs of a project that was just opened are being read. */
const [tabsReady, setTabsReady] = createSignal(false);
export { tabsReady };

let saveTabsTimer: ReturnType<typeof setTimeout> | null = null;

/** Write the open tabs now. Called before anything that would lose them. */
export function flushSavedTabs(): void {
  if (saveTabsTimer) clearTimeout(saveTabsTimer);
  saveTabsTimer = null;
  const p = project();
  if (!p || !tabsReady()) return;
  writeSavedTabs(p.rootPath, {
    tabs: openFiles().map((f) => ({
      file: f.relPath,
      ...(rememberedCursor(f.path) ?? { line: 1, col: 1 }),
    })),
    active: activeFile()?.relPath ?? null,
  });
}

createRoot(() => {
  createEffect(() => {
    if (!project() || !tabsReady()) return;
    openFiles();
    activeFile();
    cursorLine();
    cursorCol();
    if (saveTabsTimer) clearTimeout(saveTabsTimer);
    saveTabsTimer = setTimeout(flushSavedTabs, SAVE_TABS_DELAY_MS);
  });
});

async function loadTabs(p: Project, isCurrent: () => boolean): Promise<void> {
  const saved = readSavedTabs(p.rootPath);
  const read = await Promise.all(
    (saved?.tabs ?? []).map(async (tab) => {
      try {
        const file = await readTab(p, tab.file);
        return { file, tab };
      } catch (e) {
        // Deleted or renamed since last time, which needs no message.
        if (isCurrent() && !isNotFoundError(e)) {
          reportUnreadableTab(p, tab.file, e);
        }
        return null;
      }
    }),
  );
  if (!isCurrent()) return;
  const tabs = read.filter((t) => t !== null);
  if (tabs.length === 0) {
    try {
      tabs.push({
        file: await readTab(p, p.rootFile),
        tab: { file: p.rootFile, line: 1, col: 1 },
      });
    } catch (e) {
      if (isCurrent()) reportUnreadableTab(p, p.rootFile, e);
    }
    if (!isCurrent()) return;
  }
  // A file the user asked for by name goes first. The rest of the request, and
  // a file that was not open last time, is up to the editor screen.
  const intent = gotoSourceIntent();
  const asked = intent?.rootPath === p.rootPath ? intent.relPath : null;
  const front = asked ?? saved?.active ?? p.rootFile;
  batch(() => {
    for (const { file, tab } of tabs) rememberCursor(file.path, tab.line, tab.col);
    restoreTabs(
      tabs.map((t) => t.file),
      joinProjectPath(p.rootPath, front),
    );
    setTabsReady(true);
  });
}

// ----- Recovery -------------------------------------------------------------

/** Crash snapshots found when the project was opened, until they are dealt with. */
const [orphanSnapshots, setOrphanSnapshots] = createSignal<ipc.Snapshot[]>([]);
export { orphanSnapshots };
export const dismissOrphanSnapshots = (): void => {
  setOrphanSnapshots([]);
};

/** Put recovered text into its tab, replacing what the tab read from disk. */
export function restoreSnapshots(snapshots: ipc.Snapshot[]): void {
  const p = project();
  if (!p) return;
  for (const snap of snapshots) {
    const path = joinProjectPath(p.rootPath, snap.relPath);
    restoreFileContent({
      path,
      relPath: snap.relPath,
      content: snap.content,
      dirty: true,
    });
    // Without it, a save could not tell that the file changed on disk since.
    void readTab(p, snap.relPath).then(
      ({ baseHash }) => baseHash && setMissingBaseHash(path, baseHash),
      () => {
        /* The file is gone, which is why there was only the snapshot. */
      },
    );
  }
}

// ----- Unsaved text ---------------------------------------------------------

export type UnsavedChoice = "save" | "discard" | "cancel";

export interface UnsavedPrompt {
  project: Project;
  /** The project about to be opened, or null when this one is only closed. */
  next: Project | null;
  files: string[];
  /** Why saving failed, once it has been tried. */
  error: string | null;
  answer: (choice: UnsavedChoice) => void;
}

/** The question UnsavedChangesDialog is showing, if any. */
const [unsavedPrompt, setUnsavedPrompt] = createSignal<UnsavedPrompt | null>(null);
export { unsavedPrompt };

const hasUnsavedText = (): boolean => openFiles().some((f) => f.dirty);

function askAboutUnsavedText(
  leaving: Project,
  next: Project | null,
  error: string | null,
): Promise<UnsavedChoice> {
  return new Promise((resolve) => {
    setUnsavedPrompt({
      project: leaving,
      next,
      files: openFiles().filter((f) => f.dirty).map((f) => f.relPath),
      error,
      answer: (choice) => {
        setUnsavedPrompt(null);
        resolve(choice);
      },
    });
  });
}

/**
 * Save every open file. Resolves to the reason when that did not work. `asked`
 * means the user saw the list of files and chose to save them.
 */
async function trySaveAll(asked = false): Promise<string | null> {
  try {
    await saveAllDirtyFiles(asked ? { undecided: "settle-all" } : undefined);
    return null;
  } catch (e) {
    recordError("project-switch", "saving before leaving a project failed", e);
    return describeIpcError(e);
  }
}

async function settleUnsavedText(
  leaving: Project,
  next: Project | null,
): Promise<UnsavedOutcome> {
  if (!hasUnsavedText()) return "saved";
  let error: string | null = null;
  if (editorSettings().autosaveEnabled) {
    error = await trySaveAll();
    if (error === null) return "saved";
  }
  for (;;) {
    const choice = await askAboutUnsavedText(leaving, next, error);
    if (choice === "cancel") return "stay";
    if (choice === "discard") return "discarded";
    error = await trySaveAll(true);
    if (error === null) return "saved";
  }
}

/**
 * The user chose not to save. The tabs close here, which keeps autosave and saves
 * already in line from writing the text after all, but they are remembered: only
 * the text was given up, not the place in the project.
 */
async function discardUnsavedText(): Promise<void> {
  flushSavedTabs();
  setTabsReady(false);
  const unsaved = openFiles().filter((f) => f.dirty);
  // Closes every tab before the first wait; what follows clears the snapshots.
  await Promise.all(unsaved.map((f) => discardOpenFile(f.path)));
}

// ----- The session ----------------------------------------------------------

async function stopCompile(): Promise<void> {
  if (compileState() !== "compiling") return;
  await cancelActiveCompile();
  await new Promise<void>((resolve) => {
    createRoot((dispose) => {
      const done = () => {
        clearTimeout(timer);
        dispose();
        resolve();
      };
      const timer = setTimeout(done, COMPILE_STOP_TIMEOUT_MS);
      createEffect(() => {
        if (compileState() !== "compiling") done();
      });
    });
  });
}

function startLanguageServer(p: Project, isCurrent: () => boolean): void {
  const language = asLspLanguage(adapterFor(p).languageId);
  // Does nothing when one is running or the server is not installed.
  if (language) inBackground(startSession(language, p, isCurrent));
}

/** Show the PDF of an earlier build until there is a new one. */
async function showLastBuild(p: Project, isCurrent: () => boolean): Promise<void> {
  try {
    const found = await ipc.probeLastBuildOutput(p);
    // A result means a build finished meanwhile, and that one is newer.
    if (!isCurrent() || !found || lastResult() !== null) return;
    setLastResult({
      ok: true,
      outputPath: found,
      diagnostics: [],
      log: "",
      durationMs: 0,
      seeded: true,
    });
  } catch {
    /* the preview stays empty until the first compile */
  }
}

async function findOrphanSnapshots(p: Project, isCurrent: () => boolean): Promise<void> {
  try {
    const found = await ipc.listOrphanSnapshots(p.rootPath);
    if (isCurrent()) setOrphanSnapshots(found);
  } catch {
    /* recovery is best effort */
  }
}

/** Stamp the project for the library's "Last opened" order. */
const markOpened = (p: Project): void => {
  void ipc.touchProjectOpened(p.rootPath).catch(() => {});
};

const session = createProjectSession({
  readProject: ipc.openProject,
  currentProject: project,
  setProject,
  hasUnsavedText,
  settleUnsavedText,
  saveUnsavedText: async () => {
    await trySaveAll();
  },
  discardUnsavedText: () => inBackground(discardUnsavedText()),
  flushSideData: async () => {
    try {
      await flushPendingReviewSave();
      await flushPendingAiChatSaves();
    } catch (e) {
      recordError("project-switch", "flushing review or chat data failed", e);
    }
  },
  stopCompile,
  stopBackground: async () => {
    clearProjectIndex();
    await Promise.all([stopAllSessions(), stopWatching()]);
  },
  resetWorkspace: () => {
    flushSavedTabs();
    // Both only matter for a comment or an autosaved build that came in after
    // the waiting part. They pick up what they need before their first await.
    inBackground(flushPendingReviewSave());
    inBackground(cancelActiveCompile());
    setTabsReady(false);
    resetTabs();
    forgetCursors();
    resetCompileState();
    resetThreads();
    resetProjectUi();
    clearVisualPopover();
    setOrphanSnapshots([]);
    setFileToConvert(null);
    resetSearch();
    if (gotoSourceIntent()?.rootPath === project()?.rootPath) clearGotoSource();
  },
  start: (p, isCurrent) => {
    markOpened(p);
    inBackground(loadTabs(p, isCurrent));
    inBackground(loadThreads(isCurrent));
    inBackground(startWatching(p.rootPath, isCurrent, (relPaths) => {
      void reconcileOpenFilesWithDisk(p.rootPath, relPaths).catch((e: unknown) =>
        recordError("reconcile", "comparing the open tabs with the disk failed", e),
      );
      notifyDiskChange(p.rootPath, relPaths);
    }));
    // Labels and citations for local \ref and \cite completion.
    if (p.format === "latex") loadProjectIndex(p.rootPath);
    startLanguageServer(p, isCurrent);
    inBackground(showLastBuild(p, isCurrent));
    inBackground(findOrphanSnapshots(p, isCurrent));
  },
  resume: (p, isCurrent) => {
    markOpened(p);
    setProject(p);
    // The server may have crashed, or been installed, while the user was away.
    startLanguageServer(p, isCurrent);
    // Other programs, or a sync, may have changed files meanwhile.
    void reconcileOpenFilesWithDisk(p.rootPath).catch((e: unknown) =>
      recordError("reconcile", "comparing the open tabs with the disk failed", e),
    );
  },
});

// Review comments stay read-only until this install's id is known. It comes with
// the settings, which can load after the project when settings.json was locked.
createRoot(() => {
  createEffect(
    on(
      profileLocalId,
      () => {
        const root = project()?.rootPath;
        if (root) inBackground(loadThreads(() => project()?.rootPath === root));
      },
      { defer: true },
    ),
  );
});

/** Withdraw a question that a newer request makes pointless. */
const dismissUnsavedPrompt = (): void => unsavedPrompt()?.answer("cancel");

/**
 * Open the project at `path`, or come back to it when it is the open one. A
 * file requested for it before (`requestOpenFile`) is shown on arrival. One
 * requested for another project is dropped, so it cannot surface much later.
 */
export async function openProject(path: string): Promise<OpenOutcome> {
  dismissUnsavedPrompt();
  // Only what was asked before this call: a newer request brings its own open.
  const asked = gotoSourceIntent();
  const outcome = await session.open(path);
  if (
    outcome.status !== "superseded" &&
    asked === gotoSourceIntent() &&
    asked?.rootPath !== project()?.rootPath
  ) {
    clearGotoSource();
  }
  return outcome;
}

/** Close the open project; see `ProjectSession.close` for the result. */
export function closeProject(opts?: { ask?: boolean }): Promise<boolean> {
  dismissUnsavedPrompt();
  return session.close(opts);
}

/**
 * Save the open files, or ask about them, before the window closes. Resolves to
 * false when the user wants to stay.
 */
export async function settleBeforeWindowCloses(): Promise<boolean> {
  dismissUnsavedPrompt();
  for (;;) {
    const p = project();
    if (!p || !hasUnsavedText()) return true;
    const outcome = await settleUnsavedText(p, null);
    if (outcome === "stay") return false;
    if (outcome === "discarded") {
      await discardUnsavedText();
      return true;
    }
  }
}
