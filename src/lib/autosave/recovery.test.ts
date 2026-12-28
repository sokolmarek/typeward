import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import type { ToastRequest } from "~/lib/toast";

// Autosave with the real save path over an in-memory disk: what matters here is
// which text survives on disk or as a recovery copy, and what the user is told.
const h = vi.hoisted(() => ({ autosave: true }));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock(fakeDisk.ipc);
});
vi.mock("~/integrations/cloud/init", () => ({
  hasSyncConflict: () => false,
  notifyLocalSave: vi.fn(),
}));
vi.mock("~/adapters/latex/LatexAdapter", () => ({ LatexAdapter: {} }));
vi.mock("~/adapters/typst/TypstAdapter", () => ({ TypstAdapter: {} }));
vi.mock("~/stores/settings-store", () => ({
  editorSettings: () => ({
    autoCompile: false,
    autosaveEnabled: h.autosave,
    autosaveDelayMs: 0,
  }),
  compileEngine: () => "system-tex",
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { setupAutosave } from "./index";
import { holdAutosave } from "./save-queue";
import {
  discardOpenFile,
  reconcileOpenFilesWithDisk,
  saveActiveFile,
} from "~/commands/actions";
import { fakeDisk } from "~/test/fake-disk";
import { sha256Hex } from "~/lib/hash";
import { pendingToasts } from "~/lib/toast";
import {
  activeFile,
  openFile,
  openFiles,
  resetTabs,
  setActiveIndex,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";
import { __setCoarsePointerForTest } from "~/stores/viewport-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

// Hashing runs on another thread and takes its time on a busy machine.
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 100));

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

let toastMark = 0;
const errors = (): ToastRequest[] =>
  pendingToasts().filter((t) => t.id > toastMark && t.kind === "error");

beforeAll(() => setupAutosave());

beforeEach(async () => {
  resetTabs();
  setProject(projectA);
  await settle();
  h.autosave = true;
  fakeDisk.reset({ "main.tex": "v0", "b.tex": "b0" });
  await openFromDisk("main.tex");
  toastMark = pendingToasts().at(-1)?.id ?? 0;
});

describe("an autosave that fails", () => {
  it("leaves a recovery copy, warns once, and warns again after a good save", async () => {
    fakeDisk.locked.add("main.tex");
    type("main.tex", "v1");
    await settle();
    type("main.tex", "v2");
    await settle();

    expect(fakeDisk.files.get("main.tex")).toBe("v0");
    expect(fakeDisk.snapshots.get("main.tex")).toBe("v2");
    expect(activeFile()?.saveError).toBeTruthy();
    expect(errors()).toHaveLength(1);
    expect(errors()[0].title).toContain("main.tex");

    fakeDisk.locked.clear();
    type("main.tex", "v3");
    await settle();
    expect(fakeDisk.files.get("main.tex")).toBe("v3");
    expect(activeFile()?.saveError).toBeUndefined();
    expect(fakeDisk.snapshots.size).toBe(0);

    fakeDisk.locked.add("main.tex");
    type("main.tex", "v4");
    await settle();
    expect(errors()).toHaveLength(2);
  });

  it("does not promise a recovery copy it could not write", async () => {
    fakeDisk.locked.add("main.tex");
    type("main.tex", "v1");
    await settle();
    const withCopy = errors()[0].description;
    fakeDisk.locked.clear();
    await saveActiveFile();

    fakeDisk.locked.add("main.tex");
    fakeDisk.snapshotsFail = true;
    type("main.tex", "v2");
    await settle();
    expect(errors()).toHaveLength(2);
    expect(errors()[1].description).not.toBe(withCopy);
  });

  it("names a key only where there is a keyboard", async () => {
    const hint = async () => {
      fakeDisk.locked.add("main.tex");
      type("main.tex", `v${errors().length + 1}`);
      await settle();
      fakeDisk.locked.clear();
      await saveActiveFile();
      return errors().at(-1)!.description;
    };
    expect(await hint()).toContain("Save and compile");
    __setCoarsePointerForTest(true);
    expect(await hint()).toContain('select "Not saved"');
    __setCoarsePointerForTest(false);
  });
});

describe("while saves are held", () => {
  it("writes nothing, then catches up with every edited tab", async () => {
    await openFromDisk("b.tex");
    const release = holdAutosave();
    type("b.tex", "b1");
    await settle();
    setActiveIndex(0);
    type("main.tex", "v1");
    await settle();
    expect(Object.fromEntries(fakeDisk.files)).toEqual({ "main.tex": "v0", "b.tex": "b0" });

    release();
    await settle();
    expect(Object.fromEntries(fakeDisk.files)).toEqual({ "main.tex": "v1", "b.tex": "b1" });
  });
});

describe("a file that waits for the user's decision", () => {
  it("is kept as a recovery copy instead of being saved", async () => {
    const release = holdAutosave();
    type("main.tex", "mine");
    fakeDisk.files.set("main.tex", "theirs");
    await reconcileOpenFilesWithDisk("/A");
    release();
    await settle();
    type("main.tex", "mine, longer");
    await settle();

    expect(fakeDisk.files.get("main.tex")).toBe("theirs");
    expect(fakeDisk.snapshots.get("main.tex")).toBe("mine, longer");
    expect([...fakeDisk.files.keys()]).toEqual(["main.tex", "b.tex"]);
  });
});

describe("discarding", () => {
  it.each([true, false])("leaves nothing behind with autosave %s", async (autosave) => {
    h.autosave = autosave;
    type("main.tex", "regret");
    if (!autosave) {
      await settle();
      expect(fakeDisk.snapshots.get("main.tex")).toBe("regret");
      type("main.tex", "regret more");
    }
    await discardOpenFile("/A/main.tex");
    await settle();

    expect(openFiles()).toEqual([]);
    expect(fakeDisk.files.get("main.tex")).toBe("v0");
    expect(fakeDisk.snapshots.size).toBe(0);
  });

  it("does not stop later edits of the same file from being kept", async () => {
    h.autosave = false;
    type("main.tex", "again");
    await settle();
    await discardOpenFile("/A/main.tex");
    await openFromDisk("main.tex");
    type("main.tex", "again");
    await settle();
    expect(fakeDisk.snapshots.get("main.tex")).toBe("again");
  });
});

describe("switching straight to another project", () => {
  const projectB: Project = { ...projectA, rootPath: "/B", name: "B" };
  // The order the editor screen does it in, each step seen by the autosave.
  const switchToB = (): void => {
    setProject(projectB);
    resetTabs();
  };

  it("saves the last edit to the project it was made in", async () => {
    fakeDisk.files.set("/B/main.tex", "text of B");
    type("main.tex", "edited in A");
    switchToB();
    await settle();

    expect(Object.fromEntries(fakeDisk.files)).toEqual({
      "main.tex": "edited in A",
      "b.tex": "b0",
      "/B/main.tex": "text of B",
    });
  });

  it.each([0, 1])("leaves no recovery copy in the other project (%i)", async (idle) => {
    h.autosave = false;
    type("main.tex", "edited in A");
    if (idle) await settle();
    switchToB();
    await settle();

    expect([...fakeDisk.snapshots]).toEqual([["main.tex", "edited in A"]]);
  });
});
