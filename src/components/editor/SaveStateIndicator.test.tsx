import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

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
  editorSettings: () => ({ autoCompile: false }),
  compileEngine: () => "system-tex",
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { SaveStateIndicator } from "./SaveStateIndicator";
import { Toaster } from "~/components/feedback/Toaster";
import { reconcileOpenFilesWithDisk, saveActiveFile } from "~/commands/actions";
import { fakeDisk } from "~/test/fake-disk";
import {
  openFile,
  resetTabs,
  setProject,
  updateFileContentByPath,
} from "~/stores/editor-store";

const projectA: Project = { rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" };

beforeEach(() => {
  resetTabs();
  setProject(projectA);
  fakeDisk.reset({ "main.tex": "v0", "b.tex": "b0" });
  openFile({ path: "/A/main.tex", relPath: "main.tex", content: "v0", dirty: false });
  updateFileContentByPath("/A/main.tex", "v1");
});

const notice = (): HTMLElement | null => screen.queryByRole("button", { name: /^Not saved/ });

describe("the not-saved notice", () => {
  it("stays while a save keeps failing, also from another tab, and retries on click", async () => {
    render(() => <SaveStateIndicator />);
    expect(notice()).toBeNull();

    fakeDisk.locked.add("main.tex");
    await saveActiveFile().catch(() => {});
    expect(notice()?.textContent).toContain("main.tex");
    openFile({ path: "/A/b.tex", relPath: "b.tex", content: "b0", dirty: false });
    expect(notice()?.textContent).toContain("main.tex");

    fakeDisk.locked.clear();
    fireEvent.click(notice()!);
    await waitFor(() => expect(notice()).toBeNull());
    expect(fakeDisk.files.get("main.tex")).toBe("v1");
  });

  it("asks again about a file whose question was closed", async () => {
    render(() => (
      <>
        <Toaster />
        <SaveStateIndicator />
      </>
    ));
    fakeDisk.files.set("main.tex", "theirs");
    await reconcileOpenFilesWithDisk("/A", ["main.tex"]);
    await waitFor(() => screen.getByRole("button", { name: "Keep mine" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull());

    fireEvent.click(notice()!);
    await waitFor(() => screen.getByRole("button", { name: "Reload" }));

    // Settled some other way, so the question on screen has no point any more.
    await saveActiveFile();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reload" })).toBeNull());
    expect(notice()).toBeNull();
    expect(fakeDisk.files.get("main.tex")).toBe("v1");
  });
});
