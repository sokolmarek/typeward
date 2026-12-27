import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// The dialog, the updater and the save path are real; only the disk, the
// updater plugin and the stores that talk to other services are stand-ins.
const h = vi.hoisted(() => ({ install: vi.fn(), relaunch: vi.fn() }));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({ ...fakeDisk.ipc, saveSettings: async () => {} });
});
vi.mock("@tauri-apps/plugin-updater", () => ({
  check: async () => ({
    version: "9.9.9",
    currentVersion: "0.1.0",
    downloadAndInstall: h.install,
    close: async () => {},
  }),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: h.relaunch }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/stores/ai-chat-store", () => ({
  abortActiveAiStream: vi.fn(),
  flushPendingAiChatSaves: vi.fn(async () => {}),
}));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalSave: vi.fn() }));
vi.mock("~/adapters/latex/LatexAdapter", () => ({ LatexAdapter: {} }));
vi.mock("~/adapters/typst/TypstAdapter", () => ({ TypstAdapter: {} }));

import { UpdateDialog } from "./UpdateDialog";
import { checkForUpdates } from "~/lib/updater";
import { fakeDisk } from "~/test/fake-disk";
import {
  openFile,
  openFiles,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

const openEdited = (rel: string): void => {
  openFile({ path: `/A/${rel}`, relPath: rel, content: "old", dirty: false });
  updateFileContentByPath(`/A/${rel}`, `edited ${rel}`);
};

const button = (name: string): HTMLElement => screen.getByRole("button", { name });

beforeEach(async () => {
  h.install.mockReset().mockResolvedValue(undefined);
  h.relaunch.mockReset().mockResolvedValue(undefined);
  fakeDisk.reset({ "main.tex": "old", "locked.tex": "old" });
  resetTabs();
  setProject(projectA);
  openEdited("main.tex");
  openEdited("locked.tex");
  render(() => <UpdateDialog />);
  await checkForUpdates({ silent: false });
  await waitFor(() => button("Install and relaunch"));
});

describe("installing with unsaved files", () => {
  it("saves everything and installs when it can", async () => {
    fireEvent.click(button("Install and relaunch"));
    await waitFor(() => expect(h.relaunch).toHaveBeenCalled());
    expect(Object.fromEntries(fakeDisk.files)).toEqual({
      "main.tex": "edited main.tex",
      "locked.tex": "edited locked.tex",
    });
  });

  it("does not install over a file it could not save, and names it", async () => {
    fakeDisk.locked.add("locked.tex");
    fireEvent.click(button("Install and relaunch"));

    await waitFor(() => button("Install anyway"));
    expect(screen.getByRole("dialog").textContent).toContain("locked.tex");
    expect(screen.getByRole("dialog").textContent).not.toContain("main.tex");
    expect(h.install).not.toHaveBeenCalled();
    expect(fakeDisk.files.get("main.tex")).toBe("edited main.tex");
    expect(fakeDisk.snapshots.get("locked.tex")).toBe("edited locked.tex");

    fireEvent.click(button("Cancel"));
    await waitFor(() => button("Install and relaunch"));
    expect(h.install).not.toHaveBeenCalled();
    expect(openFiles().find((f) => f.relPath === "locked.tex")?.dirty).toBe(true);

    // Cancelling gives the user the chance to fix the cause and go on.
    fakeDisk.locked.clear();
    fireEvent.click(button("Install and relaunch"));
    await waitFor(() => expect(h.install).toHaveBeenCalledTimes(1));
    expect(fakeDisk.files.get("locked.tex")).toBe("edited locked.tex");
  });

  it("installs when the user accepts losing the named files, and only those", async () => {
    fakeDisk.locked.add("locked.tex");
    fireEvent.click(button("Install and relaunch"));
    await waitFor(() => button("Install anyway"));

    fakeDisk.locked.add("main.tex");
    updateFileContentByPath("/A/main.tex", "edited again");
    fireEvent.click(button("Install anyway"));
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain("main.tex"),
    );
    expect(h.install).not.toHaveBeenCalled();

    fireEvent.click(button("Install anyway"));
    await waitFor(() => expect(h.install).toHaveBeenCalledTimes(1));
  });

  it("does not promise a recovery copy it could not write", async () => {
    fakeDisk.locked.add("locked.tex");
    fakeDisk.snapshotsFail = true;
    fireEvent.click(button("Install and relaunch"));
    await waitFor(() => button("Install anyway"));
    expect(screen.getByRole("dialog").textContent).not.toMatch(/recovery copy of/);
  });
});
