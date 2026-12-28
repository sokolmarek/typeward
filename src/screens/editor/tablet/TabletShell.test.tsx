import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    asGrammarDialect: vi.fn(() => undefined),
    grammarCheck: vi.fn(async () => ({
      diagnostics: [],
      languages: ["en"],
      missing: [],
      unclear: false,
      complete: true,
    })),
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    scanProjectTodos: vi.fn(async () => []),
  });
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/components/pdf/PdfViewer", () => ({ PdfViewer: () => "pages" }));
vi.mock("~/components/pdf/PreviewBridge", () => ({ PreviewBridge: () => null }));
// It needs a router.
vi.mock("~/components/editor/ProjectSwitcherMenu", () => ({ ProjectSwitcherMenu: () => null }));
vi.mock("~/components/editor/EditorSidebar", () => ({
  EditorSidebar: (props: { onSelectFile: (rel: string) => void }) => {
    const file = document.createElement("button");
    file.textContent = "picked.tex";
    file.onclick = () => props.onSelectFile("picked.tex");
    return file;
  },
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

import {
  openFile,
  openFiles,
  resetCompileState,
  resetTabs,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { setLayoutChoice } from "~/stores/layout-mode";
import { editorSettings, setEditorSettings } from "~/stores/settings-store";
import {
  editorLayout,
  focusMode,
  revealLogs,
  setEditorLayout,
  setFocusMode,
} from "~/stores/ui-store";
import {
  __setCoarsePointerForTest,
  logsSheetOpen,
  setLogsSheetOpen,
  setSoftKeyboardOpen,
} from "~/stores/viewport-store";
import { TextShell } from "../shells/text-shell";
import { startFind } from "./find-state";
import { showPanel } from "./state";

const TEXT = "\\textbf{one} and \\textbf{two}";
const file = (name: string, content = TEXT) => ({
  path: `/A/${name}`,
  relPath: name,
  content,
  dirty: false,
});

const show = async () => {
  const onSelectFile = vi.fn(async () => true);
  render(() => <TextShell onSelectFile={onSelectFile} />);
  await vi.waitFor(() => expect(getActiveEditorView()).not.toBeNull());
  const view = getActiveEditorView()!;
  // The editor of the test before may have left a selection for this file.
  view.dispatch({ selection: { anchor: 0 } });
  return { onSelectFile, view };
};
const bar = () => within(screen.getByRole("toolbar", { name: "Editor" }));
const tap = (name: string | RegExp) => fireEvent.click(bar().getByRole("button", { name }));
const dialog = (name: string) => screen.queryByRole("dialog", { name });
const paneHidden = (name: string) =>
  document.querySelector(`[data-pane="${name}"]`)!.closest("[data-pane-hidden]") !== null;

beforeEach(() => {
  setLayoutChoice("tablet");
  setEditorLayout("split");
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
  resetTabs();
  resetCompileState();
  openFile(file("main.tex"));
});
afterEach(() => {
  cleanup();
  showPanel(null);
  setSoftKeyboardOpen(false);
  setLayoutChoice("automatic");
});

describe("the panes", () => {
  it("stay mounted when only one of them is shown", async () => {
    const { view } = await show();
    tap("PDF");
    expect(editorLayout()).toBe("preview");
    expect([paneHidden("editor"), paneHidden("preview")]).toEqual([true, false]);
    tap("Text");
    expect([paneHidden("editor"), paneHidden("preview")]).toEqual([false, true]);
    expect(getActiveEditorView()).toBe(view);
  });
});

describe("the bar", () => {
  it("offers no tabs and tools above the text", async () => {
    await show();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getAllByRole("toolbar")).toHaveLength(1);
  });

  it("keeps Compile as its last button in every state", async () => {
    const { view } = await show();
    const last = () => bar().getAllByRole("button").at(-1)!.getAttribute("aria-label");
    expect(last()).toBe("Compile");
    setSoftKeyboardOpen(true);
    expect(bar().getByRole("button", { name: "Insert backslash" })).toBeTruthy();
    expect(last()).toBe("Compile");
    view.dispatch({ selection: { anchor: 0, head: 7 } });
    expect(bar().getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(last()).toBe("Compile");
    tap("Find");
    expect(bar().getByRole("textbox", { name: "Find in the file" })).toBeTruthy();
    expect(last()).toBe("Compile");
  });

  it("does not take the focus from the text", async () => {
    await show();
    const button = bar().getByRole("button", { name: "Undo" });
    expect(fireEvent.mouseDown(button)).toBe(false);
  });

  it("shows how many errors the build has, and opens the log", async () => {
    await show();
    setLastResult({
      ok: false,
      diagnostics: [
        { severity: "error", message: "Undefined control sequence", file: "main.tex", line: 1 },
      ],
      log: "",
      durationMs: 1,
    });
    setCompileState("error");
    tap(/^Compile failed, 1 error/);
    expect(logsSheetOpen()).toBe(true);
    expect(dialog("Logs")).not.toBeNull();
    tap(/^Compile failed, 1 error/);
    expect(dialog("Logs")).toBeNull();
  });
});

describe("a sheet", () => {
  it("replaces the one that is open, and goes with Escape", async () => {
    await show();
    tap("Files");
    expect(dialog("Project files")).not.toBeNull();
    tap("More");
    expect(dialog("Project files")).toBeNull();
    expect(dialog("More")).not.toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(dialog("More")).toBeNull();
  });

  it.each(["Find", "Symbols"])("makes room for %s", async (tool) => {
    await show();
    tap("More");
    expect(dialog("More")).not.toBeNull();
    tap(tool);
    await vi.waitFor(() => expect(dialog("More")).toBeNull());
  });

  it("has Undo, Redo and Find for a bar without the room", async () => {
    const { view } = await show();
    const before = view.state.doc.toString();
    view.dispatch({ changes: { from: 0, insert: "new " }, userEvent: "input.type" });
    tap("More");
    const more = within(dialog("More")!);
    fireEvent.click(more.getByRole("button", { name: "Undo" }));
    expect(view.state.doc.toString()).toBe(before);
    fireEvent.click(more.getByRole("button", { name: "Redo" }));
    expect(view.state.doc.toString()).toBe(`new ${before}`);
    fireEvent.click(more.getByRole("button", { name: "Find" }));
    await vi.waitFor(() => expect(dialog("More")).toBeNull());
    expect(bar().getByRole("textbox", { name: "Find in the file" })).toBeTruthy();
  });

  it("closes after a file was chosen in it", async () => {
    const { onSelectFile } = await show();
    tap("Files");
    fireEvent.click(screen.getByRole("button", { name: "picked.tex" }));
    await vi.waitFor(() => expect(dialog("Project files")).toBeNull());
    expect(onSelectFile).toHaveBeenCalledWith("picked.tex");
  });

  it("lists the open files, to go to one or to close it", async () => {
    openFile(file("other.tex"));
    await show();
    tap(/^other.tex. Show the open files/);
    const sheet = within(dialog("Open files")!);
    fireEvent.click(sheet.getByRole("button", { name: "Close main.tex" }));
    await vi.waitFor(() => expect(openFiles().map((f) => f.relPath)).toEqual(["other.tex"]));
  });
});

describe("the back gesture", () => {
  const back = () => fireEvent.keyDown(document, { key: "Escape" });
  let rects: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // jsdom has no layout, and what has no place on the page counts as closed.
    rects = vi
      .spyOn(Element.prototype, "getClientRects")
      .mockReturnValue([{}] as unknown as DOMRectList);
  });
  afterEach(() => rects.mockRestore());

  // Closes by itself, and does so before the bar and the sheets hear of the key.
  const over = (role: string) => {
    const el = document.body.appendChild(document.createElement("div"));
    el.setAttribute("role", role);
    return el;
  };
  let layer: HTMLElement | undefined;
  const closeLayer = () => {
    layer?.remove();
    layer = undefined;
  };
  beforeEach(() => document.addEventListener("keydown", closeLayer));
  afterEach(() => {
    document.removeEventListener("keydown", closeLayer);
    closeLayer();
  });

  it.each(["menu", "dialog"])("closes a %s and nothing else", async (role) => {
    const { view } = await show();
    view.dispatch({ selection: { anchor: 0, head: 7 } });
    layer = over(role);
    back();
    expect(layer).toBeUndefined();
    expect(view.state.selection.main.empty).toBe(false);
    back();
    expect(view.state.selection.main.empty).toBe(true);
  });

  it.each(["More", "Files"])("closes a menu in the sheet %s before the sheet", async (name) => {
    await show();
    tap(name);
    const sheets = () => screen.queryAllByRole("dialog").length;
    expect(sheets()).toBe(1);
    layer = over("menu");
    back();
    expect(sheets()).toBe(1);
    back();
    expect(sheets()).toBe(0);
  });
});

describe("the More sheet", () => {
  it("does not come back after a jump out of the log", async () => {
    await show();
    tap("More");
    revealLogs("grammar");
    expect(dialog("Logs")).toBeTruthy();
    setLogsSheetOpen(false);
    expect([dialog("Logs"), dialog("More")]).toEqual([null, null]);
  });

  it("has the log, which a narrow bar leaves out", async () => {
    await show();
    tap("More");
    fireEvent.click(within(dialog("More")!).getByRole("button", { name: /^Build log/ }));
    expect(dialog("Logs")).toBeTruthy();
  });
});

it("does not bring back a keyboard that was put away", async () => {
  __setCoarsePointerForTest(true);
  await show();
  // Only what keeps the focus in the text opens the keyboard.
  const keepsFocus = () => !fireEvent.mouseDown(bar().getByRole("button", { name: "Compile" }));
  setSoftKeyboardOpen(true);
  expect(keepsFocus()).toBe(true);
  setSoftKeyboardOpen(false);
  expect(keepsFocus()).toBe(false);
  // A floating keyboard covers nothing and is not reported.
  expect(keepsFocus()).toBe(true);
  __setCoarsePointerForTest(false);
});

it("ends the focus mode of the desktop layout", async () => {
  setFocusMode(true);
  await show();
  expect(focusMode()).toBe(false);
});

describe("find", () => {
  const field = () => bar().getByRole<HTMLInputElement>("textbox", { name: "Find in the file" });

  it("goes to a command, counts, and ends with Escape", async () => {
    const { view } = await show();
    tap("Find");
    fireEvent.input(field(), { target: { value: "\\textbf" } });
    expect(view.state.selection.main).toMatchObject({ from: 0, to: 7 });
    expect(bar().getByRole("status").textContent).toBe("1 of 2");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(bar().getByRole("status").textContent).toBe("2 of 2");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(bar().queryByRole("textbox")).toBeNull();
    expect(view.state.selection.main.empty).toBe(true);
  });

  it("ends when another file is opened, and does not come back with the first one", async () => {
    await show();
    tap("Find");
    expect(field()).toBeTruthy();
    openFile(file("other.tex"));
    await vi.waitFor(() => expect(bar().queryByRole("textbox")).toBeNull());
    openFile(file("main.tex"));
    await Promise.resolve();
    expect(bar().queryByRole("textbox")).toBeNull();
  });

  it("offers no replacing where the markup is hidden", async () => {
    await show();
    tap("Find");
    expect(bar().getByRole("button", { name: "Replace" })).toBeTruthy();
    setEditorSettings({ ...editorSettings(), visualModeLatex: true });
    expect(bar().queryByRole("button", { name: "Replace" })).toBeNull();
    setEditorSettings({ ...editorSettings(), visualModeLatex: false });
  });

  it("keeps every option on the narrowest bar", async () => {
    const wide = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(9999);
    await show();
    startFind("file");
    await vi.waitFor(() => expect(bar().queryByRole("button", { name: "Match case" })).toBeNull());
    tap("Replace");
    const row = within(screen.getByRole("group", { name: "Replace" }));
    for (const name of ["Previous match", "Match case", "Whole word", "Regular expression"]) {
      expect(row.getByRole("button", { name })).toBeTruthy();
    }
    wide.mockRestore();
  });

  it("replaces from a second row", async () => {
    const { view } = await show();
    tap("Find");
    fireEvent.input(field(), { target: { value: "\\textbf" } });
    tap("Replace");
    fireEvent.input(screen.getByRole("textbox", { name: "Replace with" }), {
      target: { value: "\\emph" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Replace all" }));
    expect(view.state.doc.toString()).toBe("\\emph{one} and \\emph{two}");
  });
});
