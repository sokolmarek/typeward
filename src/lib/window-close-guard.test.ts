import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

const h = vi.hoisted(() => ({
  onClose: null as null | ((e: { preventDefault: () => void }) => Promise<void>),
  unlisten: vi.fn(),
  destroy: vi.fn(),
  ask: vi.fn(),
  steps: [] as string[],
  tabsWhenDestroyed: null as string | null,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (fn: typeof h.onClose) => {
      h.onClose = fn;
      return h.unlisten;
    },
    destroy: h.destroy,
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: h.ask }));
vi.mock("~/ipc", async () =>
  // The settings store comes along with the session and saves on a timer.
  (await import("~/test/ipc-mock")).ipcMock({ saveSettings: vi.fn(async () => {}) }),
);
vi.mock("~/commands/actions", () => ({
  adapterFor: () => ({ languageId: "latex" }),
  saveAllDirtyFiles: vi.fn(),
  cancelActiveCompile: async () => {
    h.steps.push("compile stopped");
  },
}));
vi.mock("~/stores/review-store", () => ({
  flushPendingReviewSave: async () => {
    h.steps.push("reviews written");
  },
  loadThreads: vi.fn(),
  resetThreads: vi.fn(),
}));
vi.mock("~/stores/ai-chat-store", () => ({
  abortActiveAiStream: () => h.steps.push("chat stopped"),
  flushPendingAiChatSaves: async () => {
    h.steps.push("chat written");
  },
}));

import { openFile, resetTabs, setProject } from "~/stores/editor-store";
import { installWindowCloseGuard } from "./window-close-guard";

const project: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

/** Press the window's close button. */
const close = async () => {
  const preventDefault = vi.fn();
  await h.onClose!({ preventDefault });
  return preventDefault.mock.calls.length > 0;
};

beforeEach(async () => {
  h.steps = [];
  h.ask.mockReset();
  h.destroy.mockReset().mockImplementation(async () => {
    h.steps.push("window gone");
  });
  setProject(project);
  resetTabs();
  installWindowCloseGuard();
  await vi.waitFor(() => expect(h.onClose).not.toBeNull());
});

describe("window close guard", () => {
  it("writes pending data and stops the compiler before the window goes", async () => {
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "x", dirty: false });
    expect(await close()).toBe(true);
    expect(h.ask).not.toHaveBeenCalled();
    expect(h.steps.at(-1)).toBe("window gone");
    expect(h.steps).toEqual(
      expect.arrayContaining(["reviews written", "chat written", "chat stopped", "compile stopped"]),
    );
  });

  // Runs with no editor on screen, which is the state on Settings.
  it("keeps the window open when the user wants to go on editing", async () => {
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "x", dirty: true });
    h.ask.mockResolvedValue(false);
    expect(await close()).toBe(true);
    expect(h.ask.mock.calls[0][0]).toContain("1 file has unsaved changes");
    expect(h.steps).toEqual([]);
    expect(h.destroy).not.toHaveBeenCalled();
  });

  it("closes when the user confirms", async () => {
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: "x", dirty: true });
    h.ask.mockResolvedValue(true);
    await close();
    expect(h.steps.at(-1)).toBe("window gone");
  });
});
