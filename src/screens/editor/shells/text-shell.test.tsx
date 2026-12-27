import { undo } from "@codemirror/commands";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    scanProjectTodos: vi.fn(async () => []),
  });
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("~/components/pdf/PdfViewer", () => ({ PdfViewer: () => null }));
vi.mock("~/components/pdf/PreviewBridge", () => ({ PreviewBridge: () => null }));
vi.mock("~/components/editor/EditorSidebar", () => ({ EditorSidebar: () => null }));

import {
  closeFile,
  openFile,
  openFiles,
  renameOpenFile,
  resetCompileState,
  resetTabs,
  setActiveIndex,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { addThread, allThreads, _resetForTests } from "~/stores/review-store";
import { previewMode, setEditorLayout, setFocusMode, setPreviewMode } from "~/stores/ui-store";
import { TextShell } from "./text-shell";

const show = () => render(() => <TextShell onSelectFile={() => {}} />);
const failBuild = () => {
  setCompileState("compiling");
  setLastResult({ ok: false, diagnostics: [], log: "", durationMs: 1 });
  setCompileState("error");
};

beforeEach(() => {
  // The smallest layout: nothing here depends on the panes themselves.
  setFocusMode(true);
  setEditorLayout("editor");
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
  resetCompileState();
  setPreviewMode("pdf");
});
afterEach(cleanup);

describe("the console after a failed build", () => {
  it("opens for every failure, and stays closed on the way back from Settings", () => {
    const first = show();
    failBuild();
    expect(previewMode()).toBe("console");
    setPreviewMode("pdf");
    first.unmount();

    show();
    expect(previewMode()).toBe("pdf");
    failBuild();
    expect(previewMode()).toBe("console");
  });

  it("opens on return when the build failed while the user was in Settings", () => {
    const first = show();
    setCompileState("compiling");
    first.unmount();
    failBuild();
    expect(previewMode()).toBe("pdf");

    show();
    expect(previewMode()).toBe("console");
  });
});

describe("a tab that closes or is renamed", () => {
  const text = "one two three\n";
  const typeAtStart = (insert: string) => {
    const view = getActiveEditorView()!;
    view.dispatch({ changes: { from: 0, insert }, userEvent: "input.type" });
    return view;
  };

  beforeEach(() => {
    resetTabs();
    _resetForTests();
    openFile({ path: "/A/a.tex", relPath: "a.tex", content: text, dirty: false });
  });

  it("hands the keyboard to the editor that takes its place", () => {
    openFile({ path: "/A/c.tex", relPath: "c.tex", content: "c", dirty: false });
    show();
    const editorOf = (content: string) => {
      const view = getActiveEditorView()!;
      expect(view.state.doc.toString()).toBe(content);
      return view.contentDOM;
    };
    editorOf("c").focus();
    setActiveIndex(0);
    expect(document.activeElement).toBe(editorOf(text));
    closeFile(0);
    expect(document.activeElement).toBe(editorOf("c"));

    // Not when it was somewhere else.
    (document.activeElement as HTMLElement).blur();
    renameOpenFile("c.tex", "d.tex", "/A/d.tex");
    expect(document.activeElement).toBe(document.body);
  });

  it("does so while another window is in front", () => {
    openFile({ path: "/A/c.tex", relPath: "c.tex", content: "c", dirty: false });
    show();
    getActiveEditorView()!.contentDOM.focus();
    const inFront = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      setActiveIndex(0);
      const view = getActiveEditorView()!;
      expect(view.state.doc.toString()).toBe(text);
      expect(document.activeElement).toBe(view.contentDOM);
      closeFile(0);
      expect(document.activeElement).toBe(getActiveEditorView()!.contentDOM);
    } finally {
      inFront.mockRestore();
    }
  });

  it("can still undo past the rename", () => {
    show();
    typeAtStart("zero ");

    renameOpenFile("a.tex", "b.tex", "/A/b.tex");

    const view = getActiveEditorView()!;
    expect(view.state.doc.toString()).toBe(`zero ${text}`);
    undo(view);
    expect(view.state.doc.toString()).toBe(text);
    expect(openFiles()[0]).toMatchObject({ relPath: "b.tex", content: text });
  });

  it("keeps a comment on the words it was made about", () => {
    addThread({
      id: "t1",
      fileRelPath: "a.tex",
      fromOffset: 4,
      toOffset: 7,
      anchorText: "two",
      status: "open",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      authorId: "me",
      author: { id: "me", name: "Me" },
      comments: [],
    } as unknown as Parameters<typeof addThread>[0]);
    show();
    typeAtStart("zero ");

    closeFile(0);

    expect(allThreads()[0]).toMatchObject({ fromOffset: 9, toOffset: 12, anchorText: "two" });
  });
});
