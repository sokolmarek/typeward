import { undo } from "@codemirror/commands";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The languages the main file declares.
const declared = vi.hoisted(() => ({ languages: ["en"] }));

vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    asGrammarDialect: vi.fn(() => undefined),
    grammarCheck: vi.fn(async () => ({
      diagnostics: [],
      languages: declared.languages,
      missing: declared.languages.filter((tag) => tag !== "en"),
      unclear: declared.languages[0] === "en",
      complete: true,
    })),
    loadSettings: vi.fn(async () => Promise.reject(new Error("no IPC"))),
    saveSettings: vi.fn(async () => undefined),
    scanProjectTodos: vi.fn(async () => []),
  });
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
// The viewer shows either pages, which jsdom cannot draw, or the console.
vi.mock("~/components/pdf/PdfViewer", async () => {
  const { LogsView } = await import("~/components/editor/LogsDrawer");
  const { previewMode } = await import("~/stores/ui-store");
  return { PdfViewer: () => () => (previewMode() === "console" ? LogsView({}) : null) };
});
vi.mock("~/components/pdf/PreviewBridge", () => ({ PreviewBridge: () => null }));
vi.mock("~/components/editor/EditorSidebar", async () => {
  const { SearchPanel } = await import("~/components/editor/SearchPanel");
  return {
    EditorSidebar: (props: { tab: string; onSelectFile: (rel: string) => void }) => {
      const tab = document.createElement("button");
      tab.setAttribute("role", "tab");
      tab.onclick = () => props.onSelectFile("picked.tex");
      return [
        tab,
        () => `sidebar: ${props.tab}`,
        () => props.tab === "search" && SearchPanel({ onSelectFile: async () => false }),
      ];
    },
  };
});

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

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
import type { Diagnostic } from "~/adapters/types";
import type { GrammarDiagnostic } from "~/ipc";
import { setGrammarFileReport } from "~/stores/grammar-store";
import { setLayoutChoice } from "~/stores/layout-mode";
import { setIntegrationsSettings } from "~/stores/settings-store";
import { openProjectSearch } from "~/stores/search-store";
import {
  focusMode,
  logsTabIntent,
  previewMode,
  resetProjectUi,
  setConsolePosition,
  setEditorLayout,
  setFocusMode,
  setPreviewDetached,
  setPreviewMode,
} from "~/stores/ui-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { setLogsSheetOpen } from "~/stores/viewport-store";
import { addThread, allThreads, _resetForTests } from "~/stores/review-store";
import { TextShell } from "./text-shell";

// jsdom has no layout, and scrolling to the cursor asks for some.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const show = () => render(() => <TextShell onSelectFile={async () => false} />);
const failBuild = () => {
  setCompileState("compiling");
  setLastResult({ ok: false, diagnostics: [], log: "", durationMs: 1 });
  setCompileState("error");
};

const passBuild = () => {
  setCompileState("compiling");
  setLastResult({ ok: true, diagnostics: [], log: "", durationMs: 1 });
  setCompileState("ok");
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

it("shows the sidebar for a search in the project, out of focus mode too", () => {
  const { container } = show();
  expect(container.textContent).not.toContain("sidebar:");
  openProjectSearch();
  expect(focusMode()).toBe(false);
  expect(container.textContent).toContain("sidebar: search");
});

describe("in a narrow window", () => {
  const resize = (width: number) => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  };
  afterEach(() => resize(1024));

  // Focus mode takes the top bar away, and a tablet has no key for it.
  it.each([1200, 900, 700])("focus mode has a way out at a width of %i", (width) => {
    resize(width);
    show();
    const exit = () => screen.queryByRole("button", { name: "Exit focus" });
    expect(exit()).not.toBeNull();
    exit()!.click();
    expect(focusMode()).toBe(false);
    expect(exit()).toBeNull();
  });

  it("a search in the project opens the drawer with the cursor in its field", async () => {
    resize(900);
    show();
    openProjectSearch();
    // The drawer takes the focus one frame after it opens.
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Search the project");
  });

  describe("a file picked in the drawer", () => {
    const pick = async () => {
      resize(900);
      setFocusMode(false);
      resetTabs();
      render(() => (
        <TextShell
          onSelectFile={async (rel) => {
            openFile({ path: `/A/${rel}`, relPath: rel, content: rel, dirty: false });
            return true;
          }}
        />
      ));
      const toggle = document.querySelector<HTMLElement>("[data-files-toggle]")!;
      toggle.focus();
      toggle.click();
      const drawer = document.querySelector<HTMLElement>('[role="dialog"]')!;
      drawer.querySelector<HTMLElement>('[role="tab"]')!.focus();
      drawer.querySelector<HTMLElement>('[role="tab"]')!.click();
      await new Promise((done) => setTimeout(done));
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    };
    const native = globalThis as { __TAURI_INTERNALS__?: unknown };
    afterEach(() => {
      delete native.__TAURI_INTERNALS__;
      setLayoutChoice("automatic");
    });

    it("is ready to type in", async () => {
      await pick();
      expect(document.activeElement).toBe(getActiveEditorView()!.contentDOM);
    });

    it("does not bring up the keyboard of a tablet", async () => {
      setLayoutChoice("desktop");
      native.__TAURI_INTERNALS__ = { metadata: { platform: "android" } };
      await pick();
      expect(getActiveEditorView()!.state.doc.toString()).toBe("picked.tex");
      expect(document.activeElement).not.toBe(getActiveEditorView()!.contentDOM);
    });
  });
});

it("keeps the tab of the open file in view", () => {
  const shown: (string | null)[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    if (this.getAttribute("role") === "tab") shown.push(this.getAttribute("aria-label"));
  };
  resetTabs();
  setFocusMode(false);
  show();
  for (const rel of ["a.tex", "b.tex", "c.tex"])
    openFile({ path: `/A/${rel}`, relPath: rel, content: "", dirty: false });
  setActiveIndex(0);
  expect(shown.at(-1)).toBe("a.tex");
  openFile({ path: "/A/c.tex", relPath: "c.tex", content: "", dirty: false });
  expect(shown.at(-1)).toBe("c.tex");
});

it("opens the log sheet of a tablet on the log, not folded away", () => {
  window.innerWidth = 700;
  window.dispatchEvent(new Event("resize"));
  try {
    show();
    setLastResult({ ok: true, diagnostics: [], log: "This is pdfTeX", durationMs: 1 });
    setCompileState("ok");
    setLogsSheetOpen(true);
    const sheet = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Logs"]')!;
    expect(sheet.textContent).toContain("This is pdfTeX");
    sheet.querySelector<HTMLElement>('[aria-label="Close logs"]')!.click();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    setLogsSheetOpen(false);
    window.innerWidth = 1024;
    window.dispatchEvent(new Event("resize"));
  }
});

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

  it("opens on the errors and gives the pane back after the next good build", async () => {
    show();
    setPreviewMode("ai");
    failBuild();
    await Promise.resolve();
    expect(logsTabIntent()?.tab).toBe("errors");
    failBuild();
    expect(previewMode()).toBe("console");
    passBuild();
    expect(previewMode()).toBe("ai");
  });

  it("stays where the user put it", () => {
    show();
    failBuild();
    setPreviewMode("pdf");
    setPreviewMode("console");
    passBuild();
    expect(previewMode()).toBe("console");

    // A mode remembered in one project is not for the next one.
    setPreviewMode("ai");
    failBuild();
    resetProjectUi();
    passBuild();
    expect(previewMode()).toBe("pdf");
  });
});

describe("the build indicator in the status bar", () => {
  const indicator = () =>
    document.querySelector<HTMLButtonElement>('[title="Show the build log"]');
  const problem = (severity: "error" | "warning"): Diagnostic => ({
    severity,
    file: "main.tex",
    line: 1,
    message: "",
    source: "compile",
  });

  beforeEach(() => {
    setFocusMode(false);
    setEditorLayout("split");
    show();
  });

  it("says nothing until something was compiled", () => {
    expect(indicator()).toBeNull();
    // A PDF from an earlier session.
    setLastResult({ ok: true, diagnostics: [], log: "", durationMs: 0, seeded: true });
    setCompileState("ok");
    expect(indicator()).toBeNull();
    expect(document.body.textContent).not.toContain("0.1 s");
  });

  it("says how the build went, once, and leads to what it said", async () => {
    setLastResult({ ok: true, diagnostics: [], log: "This is pdfTeX", durationMs: 1511 });
    setCompileState("ok");
    expect(indicator()?.textContent).toBe("1.5 s");
    expect(indicator()?.getAttribute("aria-label")).toBe("Compiled in 1.5 s. Show the build log");
    indicator()?.click();
    await Promise.resolve();
    expect(document.body.textContent).toContain("This is pdfTeX");
    expect(document.body.textContent?.split("1.5 s")).toHaveLength(2);

    setLastResult({ ok: true, diagnostics: [problem("warning")], log: "", durationMs: 1511 });
    expect(indicator()?.textContent).toBe("1.5 s, 1 warning");
  });

  it("says why there is no result", () => {
    setLastResult({ ok: false, diagnostics: [problem("error"), problem("error")], log: "", durationMs: 9 });
    setCompileState("error");
    expect(indicator()?.textContent).toBe("2 errors");
    // The compiler could not even start.
    setLastResult({ ok: false, diagnostics: [], log: "", durationMs: 0 });
    expect(indicator()?.textContent).toBe("Compile failed");
  });
});

describe("the problem count in the status bar", () => {
  const issue: GrammarDiagnostic = {
    severity: "warning",
    message: "Unknown word",
    file: "main.tex",
    line: 1,
    col: 1,
    endLine: 1,
    endCol: 5,
    source: "harper",
    replacements: [],
    kind: "Spelling",
    word: "xylo",
    contextHash: "1",
  };

  beforeEach(() => {
    setFocusMode(false);
    setConsolePosition("pdf-tab");
    setIntegrationsSettings((s) => ({ ...s, grammar: { enabled: true } }));
  });
  afterEach(() => {
    declared.languages = ["en"];
    resetTabs();
    setPreviewDetached(false);
    setIntegrationsSettings((s) => ({ ...s, grammar: { enabled: false } }));
  });

  it.each<[string, () => void]>([
    ["only the editor is shown", () => setEditorLayout("editor")],
    ["the preview has its own window", () => setPreviewDetached(true)],
  ])("shows the list of problems when %s", async (_case, arrange) => {
    arrange();
    const { getByTitle, findByText } = show();
    setGrammarFileReport({
      file: "main.tex",
      items: [issue],
      languages: ["en"],
      missing: [],
      unclear: false,
    });

    getByTitle("Show spelling and grammar problems").click();

    expect(await findByText("Unknown word")).toBeTruthy();
  });

  it("follows the language of the main file when a tab comes back into view", async () => {
    setEditorLayout("editor");
    for (const relPath of ["main.tex", "chapter.tex"]) {
      openFile({ path: `/A/${relPath}`, relPath, content: "Závěr práce.", dirty: false });
    }
    const { findByText } = show();
    await findByText("Language not clear");
    setActiveIndex(0);
    await findByText("Language not clear");

    // Declared in a file of its own that the main one loads.
    declared.languages = ["cs"];
    setActiveIndex(1);
    await findByText("No Czech dictionary");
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
