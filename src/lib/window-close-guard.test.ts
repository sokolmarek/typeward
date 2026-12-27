import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// Real save and session code over an in-memory disk: what matters is which text
// exists after the window is gone.
const h = vi.hoisted(() => ({
  onClose: null as null | ((e: { preventDefault: () => void }) => Promise<void>),
  steps: [] as string[],
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (fn: typeof h.onClose) => {
      h.onClose = fn;
      return () => {};
    },
    destroy: async () => h.steps.push("window gone"),
  }),
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({ ...fakeDisk.ipc, saveSettings: vi.fn(async () => {}) });
});
vi.mock("~/integrations/cloud/init", () => ({
  hasSyncConflict: () => false,
  notifyLocalSave: vi.fn(),
}));
vi.mock("~/stores/review-store", () => ({
  flushPendingReviewSave: async () => h.steps.push("reviews written"),
  loadThreads: vi.fn(),
  resetThreads: vi.fn(),
}));
vi.mock("~/stores/ai-chat-store", () => ({
  abortActiveAiStream: () => h.steps.push("chat stopped"),
  flushPendingAiChatSaves: async () => h.steps.push("chat written"),
}));

import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { editorSettings, setEditorSettings } from "~/stores/settings-store";
import { fakeDisk } from "~/test/fake-disk";
import { sha256Hex } from "~/lib/hash";
import { unsavedPrompt } from "./open-project";
import { installWindowCloseGuard } from "./window-close-guard";

const project: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

/** Press the window's close button. */
const close = async () => {
  const preventDefault = vi.fn();
  await h.onClose!({ preventDefault });
  expect(preventDefault).toHaveBeenCalled();
};
const asked = () => vi.waitFor(() => expect(unsavedPrompt()).not.toBeNull());
const autosave = (on: boolean) =>
  setEditorSettings({ ...editorSettings(), autosaveEnabled: on });
const isGone = () => h.steps.at(-1) === "window gone";

beforeEach(async () => {
  h.steps = [];
  fakeDisk.reset({ "main.tex": "on disk" });
  autosave(true);
  setProject(project);
  resetTabs();
  openFile({
    path: "/A/main.tex",
    relPath: "main.tex",
    content: "typed just now",
    dirty: true,
    baseHash: await sha256Hex("on disk"),
  });
  fakeDisk.snapshots.set("main.tex", "typed just now");
  installWindowCloseGuard();
  await vi.waitFor(() => expect(h.onClose).not.toBeNull());
});

describe("window close guard", () => {
  it("saves open files without asking when autosave is on", async () => {
    await close();
    expect(fakeDisk.files.get("main.tex")).toBe("typed just now");
    expect(isGone()).toBe(true);
  });

  it("writes pending data and stops the chat before the window goes", async () => {
    await close();
    expect(h.steps).toEqual(
      expect.arrayContaining(["reviews written", "chat written", "chat stopped"]),
    );
    expect(isGone()).toBe(true);
  });

  it("asks when autosave is off, and stays open on Cancel", async () => {
    autosave(false);
    const done = close();
    await asked();
    expect(unsavedPrompt()?.files).toEqual(["main.tex"]);
    unsavedPrompt()!.answer("cancel");
    await done;
    expect(h.steps).toEqual([]);
    expect(fakeDisk.files.get("main.tex")).toBe("on disk");
  });

  it("asks when a file cannot be saved, and closes once it can", async () => {
    fakeDisk.locked.add("main.tex");
    const done = close();
    await asked();
    expect(unsavedPrompt()?.error).toContain("main.tex");
    fakeDisk.locked.clear();
    unsavedPrompt()!.answer("save");
    await done;
    expect(fakeDisk.files.get("main.tex")).toBe("typed just now");
    expect(isGone()).toBe(true);
  });

  it("leaves neither the text nor its recovery copy behind on Don't save", async () => {
    autosave(false);
    const done = close();
    await asked();
    unsavedPrompt()!.answer("discard");
    await done;
    expect(fakeDisk.files.get("main.tex")).toBe("on disk");
    expect([...fakeDisk.snapshots]).toEqual([]);
    expect(isGone()).toBe(true);
  });

  it("asks again when the button is pressed while the question is up", async () => {
    autosave(false);
    const first = close();
    await asked();
    const second = close();
    await first;
    expect(h.steps).toEqual([]);
    await asked();
    unsavedPrompt()!.answer("save");
    await second;
    expect(isGone()).toBe(true);
  });
});
