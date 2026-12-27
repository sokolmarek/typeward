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
  resetCompileState,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import type { GrammarDiagnostic } from "~/ipc";
import { setGrammarFileReport } from "~/stores/grammar-store";
import { setIntegrationsSettings } from "~/stores/settings-store";
import {
  previewMode,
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
});
