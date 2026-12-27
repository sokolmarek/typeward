import { render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// Git as seen from outside: which branch is checked out, or no repository.
const h = vi.hoisted(() => ({ branch: null as string | null, inits: 0 }));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({
    ...fakeDisk.ipc,
    gitAvailable: () => true,
    gitStatus: async () => {
      if (h.branch === null) throw "repository at /A could not be opened";
      return { branch: h.branch, upstream: null, ahead: 0, behind: 0, files: [] };
    },
    gitInit: async () => {
      h.inits++;
      h.branch = "main";
    },
  });
});
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalSave: vi.fn() }));
vi.mock("~/adapters/latex/LatexAdapter", () => ({ LatexAdapter: {} }));
vi.mock("~/adapters/typst/TypstAdapter", () => ({ TypstAdapter: {} }));
vi.mock("~/stores/settings-store", () => ({
  editorSettings: () => ({ autoCompile: false }),
  compileEngine: () => "system-tex",
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { GitStatusBar } from "./GitStatusBar";
import { initializeRepository } from "~/commands/git-actions";
import { fakeDisk } from "~/test/fake-disk";
import { sha256Hex } from "~/lib/hash";
import { openFile, openFiles, resetTabs, setProject } from "~/stores/editor-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

beforeEach(async () => {
  h.branch = null;
  h.inits = 0;
  fakeDisk.reset({ "main.tex": "on main" });
  resetTabs();
  setProject(projectA);
  openFile({
    path: "/A/main.tex",
    relPath: "main.tex",
    content: "on main",
    dirty: false,
    baseHash: await sha256Hex("on main"),
  });
});

describe("the branch pill", () => {
  it("refreshes open tabs after another program switched the branch", async () => {
    h.branch = "main";
    render(() => <GitStatusBar />);
    await waitFor(() => screen.getByText("main"));

    h.branch = "draft";
    fakeDisk.files.set("main.tex", "on draft");
    window.dispatchEvent(new Event("focus"));

    await waitFor(() => screen.getByText("draft"));
    await waitFor(() => expect(openFiles()[0].content).toBe("on draft"));
  });

  it("appears once the project becomes a repository", async () => {
    render(() => <GitStatusBar />);
    await initializeRepository();
    await waitFor(() => screen.getByText("main"));
    expect(h.inits).toBe(1);

    // Asking again must not touch the repository that is there now.
    await initializeRepository();
    expect(h.inits).toBe(1);
  });
});
