import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real shell and sidebar over a disk in memory.
vi.mock("@tauri-apps/plugin-fs", async () => (await import("~/test/memory-fs")).pluginFsMock);
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: async (options: { defaultPath: string }) => `/projects/thesis/${options.defaultPath}`,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/integrations/cloud/init", () => ({
  notifyLocalPathsChanged: () => {},
  runningEngine: () => null,
}));
vi.mock("~/components/pdf/PreviewBridge", () => ({ PreviewBridge: () => null }));
vi.mock("~/components/pdf/PdfViewer", () => ({
  PdfViewer: () => {
    const pages = document.createElement("div");
    pages.tabIndex = 0;
    pages.setAttribute("role", "region");
    return pages;
  },
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  const { memoryFs } = await import("~/test/memory-fs");
  return ipcMock({
    saveSettings: async () => {},
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    gitAvailable: () => false,
    isDesktop: () => true,
    scanProjectTodos: vi.fn(async () => []),
    exportPandoc: async (project, format) => `${project.rootPath}/build/thesis.${format}`,
    renameProjectFile: async (root, from, to) =>
      memoryFs.rename(`${root}/${from}`, `${root}/${to}`),
  });
});

import { bootCoreCommands } from "~/commands/boot";
import { handleKeydown } from "~/commands/keyboard";
import { _resetForTests, commands, getCommand, registerCommand } from "~/commands/registry";
import { WORKSPACE_COMMANDS } from "~/commands/workspace-commands";
import { TextShell } from "~/screens/editor/shells/text-shell";
import {
  openFile,
  openFiles,
  resetTabs,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import {
  editorLayout,
  focusMode,
  outlineCollapsed,
  previewDetached,
  resetProjectUi,
  setConsolePosition,
  setEditorLayout,
  setFocusMode,
  setOutlineCollapsed,
  setPreviewDetached,
} from "~/stores/ui-store";
import {
  __setViewportWidthForTest,
  activePane,
  filesDrawerOpen,
  setActivePane,
} from "~/stores/viewport-store";
import { memoryFs } from "~/test/memory-fs";

const ROOT = "/projects/thesis";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
// jsdom has no layout: everything that is not hidden has a place here.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Element.prototype.getClientRects = function () {
  return (this.closest('[style*="display: none"]') ? [] : [{}]) as unknown as DOMRectList;
};

const run = (id: string) => {
  const command = getCommand(id)!;
  expect(command.when?.() ?? true, `${id} can run`).toBe(true);
  return command.run();
};
const offered = (id: string) => getCommand(id)!.when?.() ?? true;
/** The pane that has the keyboard. */
const at = () =>
  document.activeElement?.closest<HTMLElement>("[data-pane]")?.dataset.pane ?? null;
const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { cancelable: true, ...init });
  Object.defineProperty(event, "target", { value: document.activeElement });
  handleKeydown(event, commands());
};
const f6 = (shiftKey = false) => {
  press({ key: "F6", shiftKey });
  return at();
};
const show = async (width: number) => {
  __setViewportWidthForTest(width);
  render(() => <TextShell onSelectFile={async () => true} />);
  await waitFor(() => expect(document.querySelector(".cm-content, [role=tree]")).toBeTruthy());
};

beforeEach(() => {
  _resetForTests();
  bootCoreCommands();
  WORKSPACE_COMMANDS.forEach(registerCommand);
  memoryFs.reset();
  for (const file of ["main.tex", "notes.md"]) memoryFs.put(`${ROOT}/${file}`, file);
  resetProjectUi();
  resetTabs();
  setProject({ rootPath: ROOT, rootFile: "main.tex", format: "latex", name: "Thesis" });
  openFile({ path: `${ROOT}/main.tex`, relPath: "main.tex", content: "a", dirty: false });
  setFocusMode(false);
  setEditorLayout("split");
  setConsolePosition("drawer");
  setPreviewDetached(false);
  setActivePane("editor");
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  __setViewportWidthForTest(1024);
});

describe("going through the panes with the keyboard", () => {
  it("visits every one that is on screen, in both directions", async () => {
    await show(1440);
    expect(f6()).toBe("editor");
    expect([f6(), f6(), f6(), f6()]).toEqual(["preview", "logs", "sidebar", "editor"]);
    expect([f6(true), f6(true), f6(true)]).toEqual(["sidebar", "logs", "preview"]);
  });

  it("leaves out what the layout hides", async () => {
    setEditorLayout("editor");
    setConsolePosition("pdf-tab");
    await show(1440);
    f6();
    expect([f6(), f6()]).toEqual(["sidebar", "editor"]);
  });

  it("goes on from a field, where a letter would be typed", async () => {
    await show(1440);
    void run("view.files");
    document.querySelector<HTMLElement>("#sidebar-tab-search")!.click();
    const field = screen.getByRole("textbox", { name: "Search the project" });
    field.focus();
    expect(f6()).toBe("editor");
  });

  it("opens and closes the drawer that has the files in a narrow window", async () => {
    await show(900);
    f6();
    expect([f6(), f6(), filesDrawerOpen()]).toEqual(["preview", "logs", false]);
    expect([f6(), filesDrawerOpen()]).toEqual(["sidebar", true]);
    expect([f6(), filesDrawerOpen()]).toEqual(["editor", false]);
  });

  it("changes the pane where there is one at a time", async () => {
    await show(700);
    f6();
    expect([f6(), activePane()]).toEqual(["preview", "preview"]);
    expect([f6(), activePane()]).toEqual(["sidebar", "sidebar"]);
    expect([f6(), activePane()]).toEqual(["editor", "editor"]);
  });

  it("passes over a preview that has a window of its own", async () => {
    setPreviewDetached(true);
    await show(900);
    f6();
    expect([f6(), f6(), f6()]).toEqual(["logs", "sidebar", "editor"]);
    expect(offered("view.pdf")).toBe(false);
  });

  it("stays in a dialog", async () => {
    await show(1440);
    void run("files.new");
    const field = await screen.findByPlaceholderText("name.tex");
    field.focus();
    f6();
    expect(document.activeElement).toBe(field);
  });
});

describe.each([1440, 900, 700])("the commands on files in a window %i wide", (width) => {
  it("rename the open file, wherever the sidebar is", async () => {
    await show(width);
    if (width > 1024) setFocusMode(true);
    void run("files.rename");
    const field = await screen.findByDisplayValue("main.tex");
    fireEvent.input(field, { target: { value: "thesis.tex" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(openFiles()[0].relPath).toBe("thesis.tex"));
    expect(memoryFs.has(`${ROOT}/thesis.tex`)).toBe(true);
    expect(focusMode()).toBe(false);
  });
});

it("asks for the name of a new file in a field that is ready to type in", async () => {
  await show(900);
  void run("files.new");
  const field = await screen.findByPlaceholderText("name.tex");
  // The drawer that opened for it takes the focus a frame later.
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
  expect(document.activeElement).toBe(field);
});

describe("the commands on tabs", () => {
  it("are offered where the tabs are", async () => {
    openFile({ path: `${ROOT}/a.tex`, relPath: "a.tex", content: "", dirty: false });
    await show(1440);
    const ids = ["closeTab", "closeOtherTabs", "closeSavedTabs", "nextTab", "prevTab"];
    expect(ids.map((id) => offered(`editor.${id}`))).toEqual([true, true, true, true, true]);
    setEditorLayout("preview");
    expect(ids.map((id) => offered(`editor.${id}`))).toEqual([false, false, false, false, false]);
  });

  it("close the others, and those that are saved", async () => {
    await show(1440);
    for (const [rel, dirty] of [["a.tex", false], ["b.tex", true], ["c.tex", false]] as const) {
      openFile({ path: `${ROOT}/${rel}`, relPath: rel, content: "", dirty });
    }
    void run("editor.closeSavedTabs");
    expect(openFiles().map((f) => f.relPath)).toEqual(["b.tex"]);
    expect(offered("editor.closeSavedTabs")).toBe(false);
    expect(offered("editor.closeOtherTabs")).toBe(false);
  });
});

describe("the commands on exports", () => {
  it("save the project where somebody picks, and offer the PDF once there is one", async () => {
    await show(1440);
    expect(offered("export.pdf")).toBe(false);
    memoryFs.put(`${ROOT}/build/thesis.docx`, "word");
    await run("export.docx");
    expect(memoryFs.text(`${ROOT}/Thesis.docx`)).toBe("word");
  });
});

describe("the PDF of an earlier build", () => {
  it("is not exported after one that failed, which may have left half a file there", async () => {
    await show(1440);
    setLastResult({ ok: true, diagnostics: [], log: "", durationMs: 1, outputPath: `${ROOT}/main.pdf` });
    setCompileState("ok");
    expect(offered("export.pdf")).toBe(true);
    setCompileState("error");
    expect(offered("export.pdf")).toBe(false);
    setCompileState("idle");
    setLastResult(null);
  });
});

describe("the commands on the layout", () => {
  it("show the outline from a panel that has none", async () => {
    await show(1440);
    setOutlineCollapsed(false);
    document.querySelector<HTMLElement>("#sidebar-tab-search")!.click();
    void run("view.outline");
    expect(document.querySelector("[data-outline]")).toBeTruthy();
    expect(outlineCollapsed()).toBe(false);
    void run("view.outline");
    expect(outlineCollapsed()).toBe(true);
    void run("view.outline");
    expect(outlineCollapsed()).toBe(false);
  });

  it("offer what is not on screen already", async () => {
    await show(1440);
    expect(offered("view.split")).toBe(false);
    void run("view.preview");
    expect(editorLayout()).toBe("preview");
    void run("view.split");
    setPreviewDetached(true);
    expect([offered("view.detach"), offered("view.split")]).toEqual([false, true]);
    void run("view.reattach");
    expect(previewDetached()).toBe(false);
    __setViewportWidthForTest(900);
    expect(offered("view.editor")).toBe(false);
  });

  it("show a panel of the sidebar and go there, also from focus mode", async () => {
    await show(1440);
    setFocusMode(true);
    void run("view.todo");
    expect(document.querySelector("#sidebar-tab-todo")!.getAttribute("aria-selected")).toBe("true");
    expect(at()).toBe("sidebar");
  });
});
