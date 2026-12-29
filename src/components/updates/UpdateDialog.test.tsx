import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";

// The dialog, the updater and the save path are real; only the disk, the
// updater plugin and the stores that talk to other services are stand-ins.
const h = vi.hoisted(() => ({
  install: vi.fn(),
  relaunch: vi.fn(),
  openUrl: vi.fn(async () => {}),
  writeText: vi.fn(async () => {}),
  notes: "",
}));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { fakeDisk } = await import("~/test/fake-disk");
  return ipcMock({
    ...fakeDisk.ipc,
    saveSettings: async () => {},
    updaterInstallKind: async () => "rpm",
  });
});
vi.mock("@tauri-apps/plugin-updater", () => ({
  check: async () => ({
    version: "9.9.9",
    currentVersion: "0.1.0",
    body: h.notes,
    downloadAndInstall: h.install,
    close: async () => {},
  }),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: h.relaunch }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: h.openUrl }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: h.writeText }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/stores/ai-chat-store", () => ({
  abortActiveAiStream: vi.fn(),
  flushPendingAiChatSaves: vi.fn(async () => {}),
}));
vi.mock("~/integrations/cloud/init", () => ({ notifyLocalSave: vi.fn() }));
vi.mock("~/adapters/latex/LatexAdapter", () => ({ LatexAdapter: {} }));
vi.mock("~/adapters/typst/TypstAdapter", () => ({ TypstAdapter: {} }));

import { UpdateDialog } from "./UpdateDialog";
import { pendingToasts } from "~/lib/toast";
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

let toastMark = 0;
const toasts = () => pendingToasts().filter((t) => t.id > toastMark);

const show = async (notes = "") => {
  h.notes = notes;
  render(() => <UpdateDialog />);
  await checkForUpdates({ silent: false });
  await waitFor(() => button("Install and relaunch"));
};

beforeEach(() => {
  toastMark = pendingToasts().at(-1)?.id ?? 0;
  h.install.mockReset().mockResolvedValue(undefined);
  h.relaunch.mockReset().mockResolvedValue(undefined);
  fakeDisk.reset({ "main.tex": "old", "locked.tex": "old" });
  resetTabs();
  setProject(projectA);
  openEdited("main.tex");
  openEdited("locked.tex");
});

describe("the notes of a release", () => {
  const dialog = () => within(screen.getByRole("dialog"));

  it("have headings, lists and their line breaks", async () => {
    await show(
      [
        "What is new",
        "-----------",
        "- Find did not find \\textbf.",
        "- Focus mode is now Ctrl+Shift+D.",
        "",
        "### Before you update",
        "Save your files.",
        "Then install.",
      ].join("\n"),
    );
    await waitFor(() => dialog().getByRole("heading", { name: "Before you update" }));
    expect(dialog().getByRole("heading", { name: "What is new" })).toBeTruthy();
    expect(dialog().getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Find did not find \\textbf.",
      "Focus mode is now Ctrl+Shift+D.",
    ]);
    const last = dialog().getByText(/Save your files/);
    expect(last.querySelector("br")).not.toBeNull();
    expect(screen.getByRole("dialog").textContent).not.toMatch(/---|###/);
  });

  it("cannot bring in anything that acts", async () => {
    await show(
      [
        "<img src=x onerror=alert(1)> <script>alert(2)</script>",
        "[click](javascript:alert(3)) [more](https://example.com) ![pixel](https://example.com/p.png)",
      ].join("\n\n"),
    );
    await waitFor(() => dialog().getByText(/click/));
    const notes = screen.getByRole("dialog").querySelector(".md-preview")!;
    expect(notes.querySelectorAll("a, img, script, [onerror]")).toHaveLength(0);
    // What was HTML in the text shows as text.
    expect(notes.textContent).toContain("<script>alert(2)</script>");
  });
});

describe("an update that the system does not install", () => {
  beforeEach(() => {
    // Nothing unsaved is in the way.
    resetTabs();
  });

  it("shows how to install the .rpm by hand", async () => {
    await show();
    h.install.mockRejectedValue("Failed to install package");
    fireEvent.click(button("Install and relaunch"));

    const command = "sudo dnf install ./Typeward-9.9.9-1.*.rpm";
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(command));
    expect(screen.getByRole("alert").textContent).toContain("On Fedora");
    expect(toasts()).toEqual([]);

    fireEvent.click(button("Copy command"));
    expect(h.writeText).toHaveBeenCalledWith(command);
    fireEvent.click(button("Open the releases page"));
    expect(h.openUrl.mock.calls).toEqual([
      ["https://github.com/sokolmarek/typeward/releases/latest"],
    ]);

    fireEvent.click(button("Close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows any other failure as it is, and can try again", async () => {
    await show();
    h.install.mockRejectedValueOnce("the signature does not match");
    fireEvent.click(button("Install and relaunch"));
    await waitFor(() =>
      expect(toasts()).toMatchObject([
        { title: "Update failed to install", description: "the signature does not match" },
      ]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(await waitFor(() => button("Install and relaunch")));
    await waitFor(() => expect(h.relaunch).toHaveBeenCalled());
  });
});

describe("installing with unsaved files", () => {
  beforeEach(() => show());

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
