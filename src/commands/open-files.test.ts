import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompileResult, Project } from "~/adapters/types";
import type { ToastRequest } from "~/lib/toast";

// Real actions, editor store, hash and toast queue over an in-memory disk, so
// every assertion is about file contents, buffers or what the user is told.
const h = vi.hoisted(() => ({
  autoCompile: false,
  compile: vi.fn(),
  notifyLocalSave: vi.fn(),
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock(fakeDisk.ipc);
});
vi.mock("~/integrations/cloud/init", () => ({
  hasSyncConflict: () => false,
  notifyLocalSave: h.notifyLocalSave,
}));
vi.mock("~/adapters/latex/LatexAdapter", () => ({
  LatexAdapter: { languageId: "latex", format: "latex", compile: h.compile, commands: [] },
}));
vi.mock("~/adapters/typst/TypstAdapter", () => ({
  TypstAdapter: { languageId: "typst", format: "typst", compile: h.compile, commands: [] },
}));
vi.mock("~/stores/settings-store", () => ({
  editorSettings: () => ({ autoCompile: h.autoCompile }),
  compileEngine: () => "system-tex",
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import {
  closeTabs,
  compileActiveProject,
  deletePathAndCloseTabs,
  discardOpenFile,
  reconcileOpenFilesWithDisk,
  saveActiveFile,
  saveAllDirtyFiles,
  saveAndCompileActiveProject,
  saveOpenFile,
} from "./actions";
import { autosaveHeld } from "~/lib/autosave/save-queue";
import { fakeDisk } from "~/test/fake-disk";
import { sha256Hex } from "~/lib/hash";
import { pendingToasts } from "~/lib/toast";
import {
  closeFile,
  compileState,
  openFile,
  openFiles,
  renameOpenFile,
  resetCompileState,
  resetTabs,
  setProject,
  updateFileContentByPath,
  type OpenFile,
} from "~/stores/editor-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

const okResult: CompileResult = {
  ok: true,
  outputPath: "/A/out.pdf",
  diagnostics: [],
  log: "",
  durationMs: 1,
};

const tab = (rel: string): OpenFile => {
  const f = openFiles().find((o) => o.relPath === rel);
  if (!f) throw new Error(`${rel} is not open`);
  return f;
};

/** Open a file the way the app does: buffer and base hash from disk. */
const openFromDisk = async (rel: string): Promise<void> => {
  const content = fakeDisk.files.get(rel)!;
  openFile({
    path: `/A/${rel}`,
    relPath: rel,
    content,
    dirty: false,
    baseHash: await sha256Hex(content),
  });
};

const type = (rel: string, content: string): void =>
  updateFileContentByPath(`/A/${rel}`, content);

const conflictCopies = (): string[] =>
  [...fakeDisk.files.keys()].filter((rel) => rel.includes(".conflict-"));

let toastMark = 0;
const toasts = (): ToastRequest[] => pendingToasts().filter((t) => t.id > toastMark);
const choose = (label: string): void => {
  const action = toasts()
    .flatMap((t) => t.actions ?? [])
    .find((a) => a.label === label);
  if (!action) throw new Error(`no "${label}" action offered`);
  action.run();
};

/** Hold every write until `open()`; the first held write is announced. */
const slowDisk = () => {
  let open!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const writing = new Promise<void>((r) => (started = r));
  fakeDisk.beforeWrite = () => {
    started();
    return gate;
  };
  return { open, writing };
};

beforeEach(() => {
  vi.clearAllMocks();
  h.autoCompile = false;
  h.compile.mockReset().mockResolvedValue(okResult);
  fakeDisk.reset();
  resetTabs();
  setProject(projectA);
  resetCompileState();
  toastMark = pendingToasts().at(-1)?.id ?? 0;
});

describe("saves that queue behind another save", () => {
  it("does not mistake its own previous save for someone else's change", async () => {
    fakeDisk.reset({ "main.tex": "v0" });
    await openFromDisk("main.tex");
    const disk = slowDisk();
    type("main.tex", "v1");
    const first = saveOpenFile(projectA, tab("main.tex"));
    await disk.writing;
    type("main.tex", "v2");
    const second = saveActiveFile();
    disk.open();
    await Promise.all([first, second]);

    expect([...fakeDisk.files]).toEqual([["main.tex", "v2"]]);
    expect(tab("main.tex").dirty).toBe(false);
    expect(toasts()).toEqual([]);
  });

  it("never writes older text over newer text", async () => {
    fakeDisk.reset({ "a.tex": "a0", "m.tex": "m0" });
    await openFromDisk("a.tex");
    await openFromDisk("m.tex");
    type("a.tex", "a1");
    type("m.tex", "m1");
    const disk = slowDisk();
    const all = saveAllDirtyFiles();
    await disk.writing;
    type("m.tex", "m2");
    const own = saveActiveFile();
    disk.open();
    await Promise.all([all, own]);

    expect(Object.fromEntries(fakeDisk.files)).toEqual({ "a.tex": "a1", "m.tex": "m2" });
    expect(tab("m.tex").dirty).toBe(false);
  });

  it("does not write an older text over a tab that was saved and closed meanwhile", async () => {
    fakeDisk.reset({ "a.tex": "a0", "m.tex": "m0" });
    await openFromDisk("a.tex");
    await openFromDisk("m.tex");
    type("a.tex", "a1");
    type("m.tex", "m1");
    const disk = slowDisk();
    const slow = fakeDisk.beforeWrite;
    fakeDisk.beforeWrite = (rel, content) => (rel === "a.tex" ? slow(rel, content) : undefined);
    const all = saveAllDirtyFiles();
    await disk.writing;
    type("m.tex", "m2");
    await saveOpenFile(projectA, tab("m.tex"), { auto: true });
    expect(tab("m.tex").dirty).toBe(false);
    await closeTabs([tab("m.tex")], "Discard?", async () => false);
    disk.open();
    await all;

    expect(Object.fromEntries(fakeDisk.files)).toEqual({ "a.tex": "a1", "m.tex": "m2" });
  });

  it("does not bring back a file that was renamed while its save waited", async () => {
    fakeDisk.reset({ "old.tex": "v0" });
    await openFromDisk("old.tex");
    type("old.tex", "v1");
    const disk = slowDisk();
    const first = saveOpenFile(projectA, tab("old.tex"));
    await disk.writing;
    type("old.tex", "v2");
    const second = saveOpenFile(projectA, tab("old.tex"));
    disk.open();
    await first;
    fakeDisk.files.set("new.tex", fakeDisk.files.get("old.tex")!);
    fakeDisk.files.delete("old.tex");
    renameOpenFile("old.tex", "new.tex", "/A/new.tex");
    await second;

    expect(fakeDisk.files.has("old.tex")).toBe(false);
    expect(tab("new.tex")).toMatchObject({ content: "v2", dirty: true });
  });

  it("still writes the last edit of a tab that was closed meanwhile", async () => {
    fakeDisk.reset({ "main.tex": "v0" });
    await openFromDisk("main.tex");
    const disk = slowDisk();
    type("main.tex", "v1");
    const first = saveOpenFile(projectA, tab("main.tex"));
    await disk.writing;
    type("main.tex", "v2");
    const second = saveOpenFile(projectA, tab("main.tex"));
    closeFile(0);
    disk.open();
    await Promise.all([first, second]);

    expect([...fakeDisk.files]).toEqual([["main.tex", "v2"]]);
  });
});

describe("saving every file", () => {
  it("saves the others when one fails, and names the one that failed", async () => {
    fakeDisk.reset({ "a.tex": "a0", "b.tex": "b0", "c.tex": "c0" });
    for (const rel of ["a.tex", "b.tex", "c.tex"]) {
      await openFromDisk(rel);
      type(rel, "new");
    }
    fakeDisk.locked.add("a.tex");

    const failure = await saveAllDirtyFiles().catch((e: Error) => e.message);

    expect(failure).toContain("a.tex");
    expect(failure).not.toContain("b.tex");
    expect(fakeDisk.files.get("b.tex")).toBe("new");
    expect(fakeDisk.files.get("c.tex")).toBe("new");
    expect(openFiles().map((f) => f.dirty)).toEqual([true, false, false]);
    // The files are written at the same time, so either can be done first.
    expect(h.notifyLocalSave).toHaveBeenCalledTimes(1);
    const [root, saved] = h.notifyLocalSave.mock.calls[0] as [string, string[]];
    expect([root, [...saved].sort()]).toEqual(["/A", ["b.tex", "c.tex"]]);
  });

  it("remembers why a file is not saved until it is", async () => {
    fakeDisk.reset({ "a.tex": "a0" });
    await openFromDisk("a.tex");
    type("a.tex", "a1");
    fakeDisk.locked.add("a.tex");
    await expect(saveActiveFile()).rejects.toBeTruthy();
    expect(tab("a.tex").saveError).toContain("in use");

    fakeDisk.locked.clear();
    await saveActiveFile();
    expect(tab("a.tex").saveError).toBeUndefined();
    expect(fakeDisk.files.get("a.tex")).toBe("a1");
  });
});

describe("compiling after a save", () => {
  /** Compile that records what it read, and waits when told to. */
  const recordingCompiler = () => {
    const inputs: string[] = [];
    let finish: () => void = () => {};
    h.compile.mockImplementation(async () => {
      inputs.push(fakeDisk.files.get("main.tex")!);
      if (inputs.length === 1) await new Promise<void>((r) => (finish = r));
      return okResult;
    });
    return { inputs, finish: () => finish() };
  };

  it("compiles once more when a save lands during the run", async () => {
    h.autoCompile = true;
    fakeDisk.reset({ "main.tex": "v0" });
    await openFromDisk("main.tex");
    const compiler = recordingCompiler();

    type("main.tex", "v1");
    await saveActiveFile();
    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v1"]));
    type("main.tex", "v2");
    await saveActiveFile();
    type("main.tex", "v3");
    await saveActiveFile();
    compiler.finish();

    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v1", "v3"]));
    await vi.waitFor(() => expect(compileState()).toBe("ok"));
    expect(compiler.inputs).toEqual(["v1", "v3"]);
  });

  it("also does so for save and compile with auto-compile off", async () => {
    fakeDisk.reset({ "main.tex": "v0" });
    await openFromDisk("main.tex");
    const compiler = recordingCompiler();
    type("main.tex", "v1");
    await saveAndCompileActiveProject();
    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v1"]));
    type("main.tex", "v2");
    await saveAndCompileActiveProject();
    compiler.finish();
    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v1", "v2"]));
  });

  it("compiles text that autosave had already written when the user asks again", async () => {
    fakeDisk.reset({ "main.tex": "v0" });
    await openFromDisk("main.tex");
    const compiler = recordingCompiler();
    type("main.tex", "v1");
    await saveAndCompileActiveProject();
    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v1"]));

    type("main.tex", "v2");
    await saveOpenFile(projectA, tab("main.tex"), { auto: true });
    await saveAndCompileActiveProject();
    compiler.finish();

    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v1", "v2"]));
  });

  it("does so in a project opened while the previous one was still compiling", async () => {
    h.autoCompile = true;
    const projectB: Project = { ...projectA, rootPath: "/B", name: "B" };
    fakeDisk.reset({ "main.tex": "a0" });
    fakeDisk.files.set("/B/main.tex", "b0");
    const inputs: string[] = [];
    const finish: (() => void)[] = [];
    h.compile.mockImplementation(async (p: Project) => {
      inputs.push(fakeDisk.files.get(p === projectB ? "/B/main.tex" : "main.tex")!);
      await new Promise<void>((r) => finish.push(r));
      return okResult;
    });
    const firstRun = compileActiveProject();
    await vi.waitFor(() => expect(inputs).toEqual(["a0"]));

    setProject(projectB);
    resetTabs();
    resetCompileState();
    openFile({ path: "/B/main.tex", relPath: "main.tex", content: "b0", dirty: false });
    updateFileContentByPath("/B/main.tex", "b1");
    await saveActiveFile();
    await vi.waitFor(() => expect(inputs).toEqual(["a0", "b1"]));
    updateFileContentByPath("/B/main.tex", "b2");
    await saveActiveFile();

    finish[0]();
    await firstRun;
    finish[1]();
    await vi.waitFor(() => expect(inputs).toEqual(["a0", "b1", "b2"]));
    finish[2]();
    await vi.waitFor(() => expect(compileState()).toBe("ok"));
  });

  it("does not run again when nothing was saved meanwhile", async () => {
    fakeDisk.reset({ "main.tex": "v0" });
    const compiler = recordingCompiler();
    const run = compileActiveProject();
    await vi.waitFor(() => expect(compiler.inputs).toEqual(["v0"]));
    await compileActiveProject();
    compiler.finish();
    await run;
    await new Promise((r) => setTimeout(r));
    expect(compiler.inputs).toEqual(["v0"]);
  });
});

describe("files that change on disk under an open tab", () => {
  it("shows the new text in a tab without edits, and the next save keeps it", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    fakeDisk.files.set("main.tex", "pulled");

    await reconcileOpenFilesWithDisk("/A");

    expect(tab("main.tex")).toMatchObject({ content: "pulled", dirty: false });
    type("main.tex", "pulled and edited");
    await saveActiveFile();
    expect([...fakeDisk.files]).toEqual([["main.tex", "pulled and edited"]]);
  });

  it("keeps an edited buffer and does not autosave or compile over the disk", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    type("main.tex", "mine");
    fakeDisk.files.set("main.tex", "theirs");

    await reconcileOpenFilesWithDisk("/A");

    expect(tab("main.tex")).toMatchObject({ content: "mine", dirty: true });
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0].title).toContain("main.tex");
    expect(toasts()[0].actions?.map((a) => a.label)).toEqual(["Reload", "Keep mine"]);
    expect(fakeDisk.snapshots.get("main.tex")).toBe("mine");

    await saveOpenFile(projectA, tab("main.tex"), { auto: true });
    await compileActiveProject();
    expect([...fakeDisk.files]).toEqual([["main.tex", "theirs"]]);

    // Asking twice about the same thing is noise.
    await reconcileOpenFilesWithDisk("/A");
    expect(toasts()).toHaveLength(1);
  });

  it("Reload takes the text on disk", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    type("main.tex", "mine");
    fakeDisk.files.set("main.tex", "theirs");
    fakeDisk.snapshots.set("main.tex", "mine");
    await reconcileOpenFilesWithDisk("/A");
    const [toast] = toasts();
    expect(toast.until?.()).toBe(false);

    choose("Reload");

    await vi.waitFor(() => expect(tab("main.tex").content).toBe("theirs"));
    expect(tab("main.tex")).toMatchObject({ dirty: false, diskConflict: undefined });
    expect(toast.until?.()).toBe(true);
    await vi.waitFor(() => expect(fakeDisk.snapshots.size).toBe(0));
    expect([...fakeDisk.files]).toEqual([["main.tex", "theirs"]]);
  });

  it("Keep mine writes the buffer and keeps the other version as a copy", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    type("main.tex", "mine");
    fakeDisk.files.set("main.tex", "theirs");
    await reconcileOpenFilesWithDisk("/A");

    choose("Keep mine");

    await vi.waitFor(() => expect(tab("main.tex").dirty).toBe(false));
    expect(fakeDisk.files.get("main.tex")).toBe("mine");
    expect(conflictCopies().map((rel) => fakeDisk.files.get(rel))).toEqual(["theirs"]);
    expect(tab("main.tex").diskConflict).toBeUndefined();
  });

  it("keeps a copy of a file that is no longer UTF-8 when it saves over it", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    type("main.tex", "mine");
    fakeDisk.notUtf8.set("main.tex", "bytes in latin1");

    await saveActiveFile();

    expect(fakeDisk.files.get("main.tex")).toBe("mine");
    expect(fakeDisk.notUtf8.get("main copy.tex")).toBe("bytes in latin1");
    expect(toasts().at(-1)?.description).toContain("main copy.tex");
  });

  it("does not save over a file that is no longer UTF-8 when no copy can be made", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    type("main.tex", "mine");
    fakeDisk.notUtf8.set("main.tex", "bytes in latin1");
    fakeDisk.locked.add("main copy.tex");

    await expect(saveActiveFile()).rejects.toBeDefined();

    expect(fakeDisk.notUtf8.get("main.tex")).toBe("bytes in latin1");
    expect(tab("main.tex")).toMatchObject({ dirty: true, content: "mine" });
  });

  it("refuses to save over an undecided file unless the user asked to", async () => {
    fakeDisk.reset({ "main.tex": "old", "b.tex": "b0" });
    await openFromDisk("main.tex");
    await openFromDisk("b.tex");
    type("main.tex", "mine");
    type("b.tex", "b1");
    fakeDisk.files.set("main.tex", "theirs");
    await reconcileOpenFilesWithDisk("/A");

    await expect(saveAllDirtyFiles()).rejects.toThrow(/main\.tex/);
    expect(Object.fromEntries(fakeDisk.files)).toEqual({ "main.tex": "theirs", "b.tex": "b1" });
  });

  it("save and compile settles the file in front, not one in another tab", async () => {
    fakeDisk.reset({ "main.tex": "m0", "gone.tex": "g0", "other.tex": "o0" });
    for (const rel of ["gone.tex", "other.tex", "main.tex"]) await openFromDisk(rel);
    type("other.tex", "mine");
    type("main.tex", "mine too");
    fakeDisk.files.delete("gone.tex");
    fakeDisk.files.set("other.tex", "theirs");
    fakeDisk.files.set("main.tex", "theirs too");
    await reconcileOpenFilesWithDisk("/A");

    await saveAndCompileActiveProject();

    expect(fakeDisk.files.get("main.tex")).toBe("mine too");
    expect(fakeDisk.files.has("gone.tex")).toBe(false);
    expect(fakeDisk.files.get("other.tex")).toBe("theirs");
    expect(tab("gone.tex").diskConflict).toBe("deleted");
    expect(tab("other.tex")).toMatchObject({ content: "mine", diskConflict: "changed" });
  });

  it("does not ask about edits when the disk did not change", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    type("main.tex", "mine");
    await reconcileOpenFilesWithDisk("/A");
    expect(tab("main.tex")).toMatchObject({ content: "mine", dirty: true });
    expect(tab("main.tex").diskConflict).toBeUndefined();
    expect(toasts()).toEqual([]);
  });

  it("treats a difference in line endings as the same text, and keeps the new ones", async () => {
    fakeDisk.files.set("main.tex", "a\r\nb\r\n");
    await openFromDisk("main.tex");
    type("main.tex", "a\r\nb!\r\n");
    fakeDisk.files.set("main.tex", "a\nb!\n");
    await reconcileOpenFilesWithDisk("/A");
    expect(tab("main.tex")).toMatchObject({ content: "a\nb!\n", dirty: false });
    expect(toasts()).toEqual([]);

    type("main.tex", "a\nb?\n");
    await saveActiveFile();
    expect(fakeDisk.files.get("main.tex")).toBe("a\nb?\n");
    expect(conflictCopies()).toEqual([]);
  });

  it("keeps the text of a file that is gone, says so, and does not recreate it", async () => {
    fakeDisk.reset({ "main.tex": "text" });
    await openFromDisk("main.tex");
    fakeDisk.files.clear();

    await reconcileOpenFilesWithDisk("/A");

    expect(tab("main.tex")).toMatchObject({
      content: "text",
      dirty: true,
      diskConflict: "deleted",
    });
    expect(toasts()[0].title).toContain("main.tex");
    await saveOpenFile(projectA, tab("main.tex"), { auto: true });
    expect(fakeDisk.files.size).toBe(0);

    choose("Save it again");
    await vi.waitFor(() => expect(fakeDisk.files.get("main.tex")).toBe("text"));
    expect(tab("main.tex").diskConflict).toBeUndefined();
  });

  it("only looks at the named files, however their separators are written", async () => {
    fakeDisk.reset({ "a.tex": "a0", "ch/b.tex": "b0" });
    await openFromDisk("a.tex");
    await openFromDisk("ch/b.tex");
    fakeDisk.files.set("a.tex", "a1");
    fakeDisk.files.set("ch/b.tex", "b1");
    await reconcileOpenFilesWithDisk("/A", ["ch\\b.tex"]);
    expect(tab("a.tex").content).toBe("a0");
    expect(tab("ch/b.tex").content).toBe("b1");
  });

  it("ignores a project that is no longer open", async () => {
    fakeDisk.reset({ "main.tex": "old" });
    await openFromDisk("main.tex");
    fakeDisk.files.set("main.tex", "other project");
    await reconcileOpenFilesWithDisk("/B");
    expect(tab("main.tex").content).toBe("old");
  });
});

describe("discarding a file", () => {
  it("drops the edit, the queued save and the recovery copy", async () => {
    fakeDisk.reset({ "main.tex": "v0" });
    await openFromDisk("main.tex");
    const disk = slowDisk();
    type("main.tex", "v1");
    const first = saveOpenFile(projectA, tab("main.tex"));
    await disk.writing;
    type("main.tex", "regret");
    const second = saveOpenFile(projectA, tab("main.tex"));
    fakeDisk.snapshots.set("main.tex", "regret");

    const discarded = discardOpenFile("/A/main.tex");
    expect(openFiles()).toEqual([]);
    disk.open();
    await Promise.all([first, second, discarded]);

    expect(fakeDisk.files.get("main.tex")).toBe("v1");
    expect(fakeDisk.snapshots.size).toBe(0);
  });
});

describe("closing tabs", () => {
  beforeEach(async () => {
    fakeDisk.reset({ "a.tex": "a0", "b.tex": "b0", "c.tex": "c0" });
    for (const rel of ["a.tex", "b.tex", "c.tex"]) await openFromDisk(rel);
    type("b.tex", "b1");
    fakeDisk.snapshots.set("b.tex", "b1");
  });

  it("keeps everything open, and autosave waiting, until the user answers", async () => {
    let answer!: (discard: boolean) => void;
    const closing = closeTabs(openFiles(), "Discard?", () => new Promise((r) => (answer = r)));
    await saveOpenFile(projectA, tab("b.tex"), { auto: true });
    expect(fakeDisk.files.get("b.tex")).toBe("b0");
    answer(false);
    await closing;
    expect(openFiles()).toHaveLength(3);
    expect(tab("b.tex")).toMatchObject({ content: "b1", dirty: true });
    expect(autosaveHeld()).toBe(false);
  });

  it("closes them and drops the unsaved text when the user discards", async () => {
    await closeTabs(openFiles().slice(1), "Discard?", async () => true);
    expect(openFiles().map((f) => f.relPath)).toEqual(["a.tex"]);
    await vi.waitFor(() => expect(fakeDisk.snapshots.size).toBe(0));
    expect(fakeDisk.files.get("b.tex")).toBe("b0");
  });

  it("does not ask about tabs without edits", async () => {
    const ask = vi.fn(async () => false);
    await closeTabs([tab("a.tex"), tab("c.tex")], "Discard?", ask);
    expect(ask).not.toHaveBeenCalled();
    expect(openFiles().map((f) => f.relPath)).toEqual(["b.tex"]);
  });
});

describe("deleting a file or folder", () => {
  it("is not undone by a save already under way, and leaves no recovery copies", async () => {
    fakeDisk.reset({ "ch/a.tex": "a0", "ch/b.tex": "b0", "ch2.tex": "keep" });
    fakeDisk.snapshots.set("ch/b.tex", "from an earlier session");
    fakeDisk.snapshots.set("gone.tex", "someone else's");
    await openFromDisk("ch/a.tex");
    await openFromDisk("ch2.tex");
    const disk = slowDisk();
    type("ch/a.tex", "a1");
    const save = saveOpenFile(projectA, tab("ch/a.tex"), { auto: true });
    await disk.writing;

    const deleting = deletePathAndCloseTabs(projectA, "ch");
    disk.open();
    await Promise.all([save, deleting]);

    expect([...fakeDisk.files.keys()]).toEqual(["ch2.tex"]);
    expect([...fakeDisk.snapshots.keys()]).toEqual(["gone.tex"]);
    expect(openFiles().map((f) => f.relPath)).toEqual(["ch2.tex"]);
  });
});
