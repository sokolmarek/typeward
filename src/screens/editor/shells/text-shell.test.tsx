import { cleanup, render } from "@solidjs/testing-library";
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
vi.mock("~/components/editor/EditorSidebar", () => ({ EditorSidebar: () => null }));

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import {
  openFile,
  resetCompileState,
  resetTabs,
  setActiveIndex,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import type { GrammarDiagnostic } from "~/ipc";
import { setGrammarFileReport } from "~/stores/grammar-store";
import { setIntegrationsSettings } from "~/stores/settings-store";
import {
  logsTabIntent,
  previewMode,
  resetProjectUi,
  setConsolePosition,
  setEditorLayout,
  setFocusMode,
  setPreviewDetached,
  setPreviewMode,
} from "~/stores/ui-store";
import { TextShell } from "./text-shell";

const show = () => render(() => <TextShell onSelectFile={() => {}} />);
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
    document.querySelector<HTMLButtonElement>('[title="Compile project"], [title="Show compile errors"]')!;

  it("shows no duration for a build it did not run", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    setFocusMode(false);
    show();
    setLastResult({ ok: true, diagnostics: [], log: "", durationMs: 0, seeded: true });
    setCompileState("ok");
    expect(indicator().textContent).toBe("Last build");
    expect(indicator().getAttribute("aria-label")).toBe("Showing the last build, compile project");

    // The compiler could not even start.
    setLastResult({ ok: false, diagnostics: [], log: "", durationMs: 0 });
    setCompileState("error");
    expect(indicator().textContent).toBe("");
    expect(indicator().getAttribute("aria-label")).toBe("Compile failed, show errors");

    setLastResult({ ok: true, diagnostics: [], log: "", durationMs: 842 });
    setCompileState("ok");
    expect(indicator().textContent).toBe("842ms");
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
