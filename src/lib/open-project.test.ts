import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { Snapshot } from "~/ipc";

// The real stores, save path, autosave and session; only the edges are fake: a
// disk, the language server, the watcher and the compiler.
const h = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  /** Reads that wait until the test lets them through. */
  heldReads: new Map<string, Promise<void>>(),
  /** Files in an older encoding. */
  notUtf8: new Set<string>(),
  lockedForWriting: new Set<string>(),
  snapshots: new Map<string, string>(),
  orphans: new Map<string, unknown[]>(),
  servers: [] as string[],
  watchers: [] as string[],
  compile: null as null | { root: string; reject: (e: unknown) => void },
  /** The compiler takes its time to die. */
  holdCancel: false,
}));

const NOT_FOUND = "io error: The system cannot find the file specified. (os error 2)";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const at = (root: string, rel: string) => `${root}/${rel}`;
  return ipcMock({
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    openProject: vi.fn(async (root: string) => {
      const name = root.slice(1);
      if (!h.disk.has(at(root, "main.tex"))) throw new Error("project folder is missing");
      return { rootPath: root, rootFile: "main.tex", format: "latex", name } as Project;
    }),
    readProjectTextFile: vi.fn(async (root: string, rel: string) => {
      await h.heldReads.get(at(root, rel));
      if (h.notUtf8.has(at(root, rel))) throw "This file is not saved as UTF-8 text";
      const text = h.disk.get(at(root, rel));
      if (text === undefined) throw NOT_FOUND;
      return text;
    }),
    writeProjectTextFile: vi.fn(async (root: string, rel: string, text: string) => {
      if (h.lockedForWriting.has(at(root, rel))) throw "io error: access denied (os error 5)";
      h.disk.set(at(root, rel), text);
    }),
    writeSnapshot: vi.fn(async (root: string, rel: string, text: string) => {
      h.snapshots.set(at(root, rel), text);
    }),
    clearSnapshot: vi.fn(async (root: string, rel: string) => {
      h.snapshots.delete(at(root, rel));
    }),
    listOrphanSnapshots: vi.fn(async (root: string) => (h.orphans.get(root) ?? []) as Snapshot[]),
    touchProjectOpened: vi.fn(async () => undefined as never),
    probeLastBuildOutput: vi.fn(async () => null),
    historyRecord: vi.fn(async () => true),
    listReviewShards: vi.fn(async () => []),
    indexProject: vi.fn(async () => ({ labels: [], citations: [], truncated: false })),
    unindexProject: vi.fn(async () => undefined),
    compileCancel: vi.fn(async () => {
      if (!h.holdCancel) h.compile?.reject("compile-cancelled");
    }),
  });
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/integrations/cloud/init", () => ({
  hasSyncConflict: () => false,
  notifyDiskChange: vi.fn(),
  notifyLocalSave: vi.fn(),
}));
vi.mock("~/adapters/latex/LatexAdapter", () => ({
  LatexAdapter: {
    languageId: "latex",
    format: "latex",
    commands: [],
    compile: (p: Project) =>
      new Promise((_, reject) => {
        h.compile = { root: p.rootPath, reject };
      }),
  },
}));
vi.mock("~/lib/watcher/client", () => ({
  watchProject: vi.fn(async (projectId: string, root: string) => {
    h.watchers.push(root);
    return {
      projectId,
      onEvent: () => () => {},
      stop: async () => {
        h.watchers.splice(h.watchers.indexOf(root), 1);
      },
    };
  }),
}));
vi.mock("~/lib/lsp/client", () => ({
  wrap: (c: unknown) => c,
  startLsp: vi.fn(async ({ projectRoot }: { projectRoot: string }) => {
    h.servers.push(projectRoot);
    return {
      onClose: () => {},
      stop: async () => {
        h.servers.splice(h.servers.indexOf(projectRoot), 1);
      },
    };
  }),
}));
vi.mock("~/lib/lsp/cm6", () => ({
  pathToFileUri: (p: string) => p,
  initSession: async (client: { stop: () => Promise<void> }) => ({ stop: client.stop }),
}));

import { compileActiveProject, saveAllDirtyFiles } from "~/commands/actions";
import { setupAutosave } from "~/lib/autosave";
import { localAuthor } from "~/lib/reviews/identity";
import { createThread } from "~/lib/reviews/types";
import { pendingToasts } from "~/lib/toast";
import {
  activeFile,
  clearGotoSource,
  compileState,
  gotoSourceIntent,
  openFiles,
  project,
  requestGotoSource,
  requestOpenFile,
  setActiveIndex,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { rememberCursor, rememberedCursor } from "~/stores/editor-view-store";
import { addThread } from "~/stores/review-store";
import { buildSettings, hydrateSettings, setEditorSettings } from "~/stores/settings-store";
import { previewMode, setPreviewMode } from "~/stores/ui-store";
import { markVisualPaused, visualPaused } from "~/stores/visual-store";
import {
  closeProject,
  fileToConvert,
  flushSavedTabs,
  openProject,
  openProjectFile,
  orphanSnapshots,
  restoreSnapshots,
  tabsReady,
  unsavedPrompt,
} from "./open-project";

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Long enough for a read that was let go to be hashed and land where it should not. */
const settle = () => new Promise((r) => setTimeout(r, 100));
const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 5 });
const opened = async (path: string) => {
  const outcome = await openProject(path);
  await until(() => expect(tabsReady()).toBe(true));
  await tick();
  return outcome;
};
const tabs = () => openFiles().map((f) => f.relPath);
const edit = (path: string, text: string) => updateFileContentByPath(path, text);
const textOf = (path: string) => openFiles().find((f) => f.path === path)?.content;
const autosave = (autosaveEnabled: boolean) =>
  // The delay is longer than any test, so only the session itself saves.
  setEditorSettings((s) => ({ ...s, autosaveEnabled, autosaveDelayMs: 60_000 }));

const hold = (path: string) => {
  let release!: () => void;
  h.heldReads.set(path, new Promise<void>((r) => (release = r)));
  return () => {
    h.heldReads.delete(path);
    release();
  };
};

setupAutosave();

beforeEach(async () => {
  autosave(true);
  await closeProject({ ask: false });
  clearGotoSource();
  localStorage.clear();
  for (const m of [h.disk, h.heldReads, h.snapshots, h.orphans]) m.clear();
  h.lockedForWriting.clear();
  h.notUtf8.clear();
  h.servers.length = h.watchers.length = 0;
  h.compile = null;
  h.disk.set("/A/main.tex", "A main");
  h.disk.set("/A/ch/one.tex", "A one");
  h.disk.set("/A/ch/two.tex", "A two");
  h.disk.set("/B/main.tex", "B main");
});

afterEach(() => {
  // Nothing of one project may ever reach the folder of another.
  for (const [path, text] of [...h.disk, ...h.snapshots]) {
    if (!path.endsWith(".tex")) continue;
    expect(`${path}: ${text}`.startsWith(`${path}: ${path[1]}`)).toBe(true);
  }
});

describe("coming back to the open project", () => {
  it("keeps tabs, unsaved text, cursor, background work and the build state", async () => {
    autosave(false);
    await opened("/A");
    await openProjectFile("ch/one.tex");
    edit("/A/ch/one.tex", "A one, more");
    rememberCursor("/A/ch/one.tex", 4, 2);
    void compileActiveProject();
    await until(() => expect(h.compile).not.toBeNull());

    expect((await opened("/A")).status).toBe("open");

    expect(tabs()).toEqual(["main.tex", "ch/one.tex"]);
    expect(activeFile()).toMatchObject({ content: "A one, more" });
    expect(rememberedCursor("/A/ch/one.tex")).toEqual({ line: 4, col: 2 });
    expect(compileState()).toBe("compiling");
    expect(h.servers).toEqual(["/A"]);
    expect(h.watchers).toEqual(["/A"]);
    expect(unsavedPrompt()).toBeNull();
    h.compile?.reject("compile-cancelled");
    await tick();
  });

  it("shows what another program wrote meanwhile, but never over unsaved text", async () => {
    autosave(false);
    await opened("/A");
    await openProjectFile("ch/one.tex");
    edit("/A/ch/one.tex", "A one, mine");
    h.disk.set("/A/main.tex", "A main, changed outside");
    h.disk.set("/A/ch/one.tex", "A one, changed outside");

    await opened("/A");
    await until(() => expect(textOf("/A/main.tex")).toBe("A main, changed outside"));
    expect(textOf("/A/ch/one.tex")).toBe("A one, mine");
    // Autosave would be a third party to that choice, so the user is asked.
    await until(() =>
      expect(openFiles().find((f) => f.path === "/A/ch/one.tex")?.diskConflict).toBe("changed"),
    );
  });

  it("never replaces text typed while a file was being read again", async () => {
    autosave(false);
    await opened("/A");
    h.disk.set("/A/main.tex", "A main, changed outside");
    const release = hold("/A/main.tex");
    await openProject("/A");
    edit("/A/main.tex", "A main, typed meanwhile");
    release();
    await settle();
    expect(activeFile()).toMatchObject({ content: "A main, typed meanwhile", dirty: true });
  });
});

describe("switching projects", () => {
  it("saves without asking when autosave is on", async () => {
    await opened("/A");
    edit("/A/main.tex", "A main, edited");
    await opened("/B");
    expect(h.disk.get("/A/main.tex")).toBe("A main, edited");
    expect(tabs()).toEqual(["main.tex"]);
    expect(activeFile()?.content).toBe("B main");
    await until(() => expect(h.servers).toEqual(["/B"]));
    expect(h.watchers).toEqual(["/B"]);
  });

  it("asks when autosave is off, and saves on Save", async () => {
    autosave(false);
    await opened("/A");
    edit("/A/main.tex", "A main, edited");
    const done = openProject("/B");
    await until(() => expect(unsavedPrompt()?.files).toEqual(["main.tex"]));
    expect(project()?.rootPath).toBe("/A");
    unsavedPrompt()!.answer("save");
    expect((await done).status).toBe("open");
    expect(h.disk.get("/A/main.tex")).toBe("A main, edited");
  });

  it("stays put on Cancel", async () => {
    autosave(false);
    await opened("/A");
    edit("/A/main.tex", "A main, edited");
    const done = openProject("/B");
    await until(() => expect(unsavedPrompt()).not.toBeNull());
    unsavedPrompt()!.answer("cancel");
    expect((await done).status).toBe("kept");
    expect(textOf("/A/main.tex")).toBe("A main, edited");
    expect(h.disk.get("/A/main.tex")).toBe("A main");
  });

  it("drops the text and its recovery copy on Don't save", async () => {
    autosave(false);
    await opened("/A");
    await openProjectFile("ch/one.tex");
    edit("/A/main.tex", "A main, edited");
    edit("/A/ch/one.tex", "A one, edited");
    h.snapshots.set("/A/main.tex", "A main, edited");
    h.snapshots.set("/A/ch/one.tex", "A one, edited");
    const done = openProject("/B");
    await until(() => expect(unsavedPrompt()).not.toBeNull());
    unsavedPrompt()!.answer("discard");
    await done;
    await tick();
    expect(h.disk.get("/A/main.tex")).toBe("A main");
    expect(h.disk.get("/A/ch/one.tex")).toBe("A one");
    expect([...h.snapshots]).toEqual([]);

    // Only the text was given up, not the place in the project.
    await opened("/A");
    expect(tabs()).toEqual(["main.tex", "ch/one.tex"]);
    expect(activeFile()).toMatchObject({ relPath: "ch/one.tex", content: "A one", dirty: false });
  });

  it("saves a file that also changed on disk, once the user picked Save for it", async () => {
    await opened("/A");
    edit("/A/main.tex", "A main, mine");
    h.disk.set("/A/main.tex", "A main, theirs");
    await openProject("/A");
    await until(() => expect(activeFile()?.diskConflict).toBe("changed"));

    const done = openProject("/B");
    await until(() => expect(unsavedPrompt()?.error).toContain("also changed on disk"));
    unsavedPrompt()!.answer("save");
    expect((await done).status).toBe("open");
    expect(h.disk.get("/A/main.tex")).toBe("A main, mine");
    const copies = [...h.disk].filter(([path]) => path.includes(".conflict-"));
    expect(copies.map(([, text]) => text)).toEqual(["A main, theirs"]);
  });

  it("explains a failed save instead of losing the text", async () => {
    await opened("/A");
    edit("/A/main.tex", "A main, edited");
    h.lockedForWriting.add("/A/main.tex");
    const done = openProject("/B");
    await until(() => expect(unsavedPrompt()?.error).toContain("access denied"));
    h.lockedForWriting.clear();
    unsavedPrompt()!.answer("save");
    expect((await done).status).toBe("open");
    expect(h.disk.get("/A/main.tex")).toBe("A main, edited");
  });

  it("takes the question back when the user returns another way", async () => {
    autosave(false);
    await opened("/A");
    edit("/A/main.tex", "A main, edited");
    const toB = openProject("/B");
    await until(() => expect(unsavedPrompt()).not.toBeNull());
    expect((await opened("/A")).status).toBe("open");
    expect((await toB).status).toBe("superseded");
    expect(unsavedPrompt()).toBeNull();
    expect(textOf("/A/main.tex")).toBe("A main, edited");
  });

  it("stops a running build before the next project starts", async () => {
    await opened("/A");
    void compileActiveProject();
    await until(() => expect(h.compile?.root).toBe("/A"));
    await opened("/B");
    expect(compileState()).toBe("idle");
  });

  it("starts on the PDF even when the last project was showing its errors", async () => {
    await opened("/A");
    setPreviewMode("console");
    await opened("/B");
    expect(previewMode()).toBe("pdf");
  });

  it("keeps a file paused in visual mode for its own project only", async () => {
    await opened("/A");
    markVisualPaused("main.tex");
    await opened("/B");
    expect(visualPaused("main.tex")).toBe(false);
    await opened("/A");
    expect(visualPaused("main.tex")).toBe(true);
  });

  it("ends in A with nothing of B after A, B, A", async () => {
    await opened("/A");
    const release = hold("/B/main.tex");
    await openProject("/B");
    await openProject("/A");
    release();
    await until(() => expect(tabsReady()).toBe(true));
    await until(() => expect(h.servers).toEqual(["/A"]));
    expect(h.watchers).toEqual(["/A"]);
    expect(openFiles().map((f) => f.path)).toEqual(["/A/main.tex"]);
  });

  it("does not bring in remembered tabs that finish loading after the project was left", async () => {
    await opened("/B");
    await opened("/A");
    const release = hold("/B/main.tex");
    await openProject("/B");
    await opened("/A");
    release();
    await settle();
    expect(openFiles().map((f) => f.path)).toEqual(["/A/main.tex"]);
  });

  it("does not put a file that was still being read into the next project", async () => {
    await opened("/A");
    const release = hold("/A/ch/one.tex");
    const reading = openProjectFile("ch/one.tex");
    await opened("/B");
    release();
    expect(await reading).toBe(false);
    expect(openFiles().map((f) => f.path)).toEqual(["/B/main.tex"]);
  });
});

describe("tabs from last time", () => {
  const leaveA = async () => {
    await opened("/A");
    await openProjectFile("ch/one.tex");
    await openProjectFile("ch/two.tex");
    rememberCursor("/A/ch/one.tex", 7, 3);
    setActiveIndex(1);
    await opened("/B");
  };

  it("come back in order, with the active tab and the cursor", async () => {
    await leaveA();
    await opened("/A");
    expect(tabs()).toEqual(["main.tex", "ch/one.tex", "ch/two.tex"]);
    expect(activeFile()?.relPath).toBe("ch/one.tex");
    expect(rememberedCursor("/A/ch/one.tex")).toEqual({ line: 7, col: 3 });
  });

  it("skip files that are gone, without a message", async () => {
    await leaveA();
    h.disk.delete("/A/ch/one.tex");
    const before = pendingToasts().length;
    await opened("/A");
    expect(tabs()).toEqual(["main.tex", "ch/two.tex"]);
    expect(activeFile()).not.toBeNull();
    expect(pendingToasts()).toHaveLength(before);
  });

  it("fall back to the main file when none of them is left", async () => {
    await opened("/A");
    await openProjectFile("ch/one.tex");
    localStorage.setItem(
      "typeward.open-tabs",
      JSON.stringify([{ root: "/B", active: "old.tex", tabs: [{ file: "old.tex" }] }]),
    );
    await opened("/B");
    expect(tabs()).toEqual(["main.tex"]);
    expect(activeFile()?.relPath).toBe("main.tex");
  });

  it("are written down while the project is open, not only on leaving", async () => {
    await opened("/A");
    await openProjectFile("ch/two.tex");
    flushSavedTabs();
    expect(localStorage.getItem("typeward.open-tabs")).toContain("ch/two.tex");
  });

  it("do not take the focus from a file the user opened meanwhile", async () => {
    await leaveA();
    const release = hold("/A/ch/two.tex");
    await openProject("/A");
    await openProjectFile("main.tex");
    release();
    await until(() => expect(tabsReady()).toBe(true));
    expect(activeFile()?.relPath).toBe("main.tex");
    expect([...tabs()].sort()).toEqual(["ch/one.tex", "ch/two.tex", "main.tex"]);
  });
});

describe("a file that is not UTF-8", () => {
  it("is offered for conversion instead of failing", async () => {
    await opened("/A");
    const before = pendingToasts().length;
    h.notUtf8.add("/A/ch/one.tex");

    expect(await openProjectFile("ch/one.tex")).toBe(false);

    expect(fileToConvert()).toBe("ch/one.tex");
    expect(pendingToasts()).toHaveLength(before);
    expect(tabs()).toEqual(["main.tex"]);
    await opened("/B");
    expect(fileToConvert()).toBeNull();
  });

  it("is named, with the way to convert it, when it is the main file", async () => {
    h.notUtf8.add("/A/main.tex");
    await opened("/A");
    const toast = pendingToasts().at(-1)!;
    expect(toast.title).toBe(`Couldn't open "main.tex"`);
    expect(fileToConvert()).toBeNull();
    toast.actions![0].run();
    expect(fileToConvert()).toBe("main.tex");
  });
});

describe("requests for a file", () => {
  it("win over the tab that was active last time", async () => {
    await opened("/A");
    await openProjectFile("ch/one.tex");
    await opened("/B");
    requestOpenFile("/A", "main.tex");
    await opened("/A");
    expect(activeFile()?.relPath).toBe("main.tex");
    // Still there for the editor, which has the cursor to place.
    expect(gotoSourceIntent()?.relPath).toBe("main.tex");
  });

  it("are dropped when their project is left", async () => {
    await opened("/A");
    requestGotoSource("main.tex", 412);
    await opened("/B");
    expect(gotoSourceIntent()).toBeNull();
  });

  it("are dropped when their project is closed", async () => {
    await opened("/A");
    requestGotoSource("main.tex", 412);
    await closeProject();
    expect(gotoSourceIntent()).toBeNull();
  });

  it("are dropped when another project opens, or theirs fails to", async () => {
    requestOpenFile("/B", "main.tex");
    await opened("/A");
    expect(gotoSourceIntent()).toBeNull();

    requestOpenFile("/Gone", "main.tex");
    expect((await openProject("/Gone")).status).toBe("failed");
    expect(gotoSourceIntent()).toBeNull();
    expect(project()?.rootPath).toBe("/A");
  });
});

describe("review comments", () => {
  const comment = () => createThread("main.tex", 0, 1, "A", localAuthor(), "please check");

  // The id a comment is signed with comes from settings.json, so it is missing
  // while that file cannot be read and arrives when a retry succeeds.
  it("are kept once the settings arrive after the project", async () => {
    await opened("/A");
    const settings = buildSettings();
    hydrateSettings({ ...settings, profile: { ...settings.profile!, localId: "me" } });
    autosave(true);
    await tick();
    addThread(comment());
    await opened("/B");
    expect(h.disk.get("/A/.typeward/reviews/me.json")).toContain("please check");
  });

  it("written while the switch was already under way still reach their project", async () => {
    await opened("/A");
    void compileActiveProject();
    await until(() => expect(h.compile).not.toBeNull());
    h.holdCancel = true;
    const done = openProject("/B");
    await tick();
    addThread(comment());
    h.holdCancel = false;
    h.compile?.reject("compile-cancelled");
    await done;
    await until(() =>
      expect(h.disk.get("/A/.typeward/reviews/me.json")).toContain("please check"),
    );
  });
});

describe("recovery and closing", () => {
  it("notices a later change on disk under text that was restored", async () => {
    h.disk.set("/A/ch/one.tex", "A one");
    await opened("/A");
    restoreSnapshots([
      { relPath: "ch/one.tex", content: "A one, recovered", snapshotMtime: 2, fileMtime: 1 },
    ]);
    const tab = () => openFiles().find((f) => f.path === "/A/ch/one.tex");
    expect(tab()).toMatchObject({ content: "A one, recovered", dirty: true });
    await until(() => expect(tab()?.baseHash).toBeDefined());

    h.disk.set("/A/ch/one.tex", "A one, theirs");
    await saveAllDirtyFiles();
    expect(h.disk.get("/A/ch/one.tex")).toBe("A one, recovered");
    const copies = [...h.disk].filter(([path]) => path.includes(".conflict-"));
    expect(copies.map(([, text]) => text)).toEqual(["A one, theirs"]);
  });

  it("offers a project's own snapshots only, and only while it is open", async () => {
    const snap = { relPath: "main.tex", content: "A lost", snapshotMtime: 1 };
    h.orphans.set("/A", [snap]);
    await opened("/A");
    await until(() => expect(orphanSnapshots()).toHaveLength(1));
    await opened("/B");
    expect(orphanSnapshots()).toEqual([]);
  });

  it("saves the text and stops everything", async () => {
    await opened("/A");
    await until(() => expect(h.servers).toEqual(["/A"]));
    edit("/A/main.tex", "A main, edited");
    expect(await closeProject()).toBe(true);
    expect(project()).toBeNull();
    expect(openFiles()).toEqual([]);
    expect(h.disk.get("/A/main.tex")).toBe("A main, edited");
    expect([h.servers, h.watchers]).toEqual([[], []]);
  });
});
