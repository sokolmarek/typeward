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
  resetCompileState,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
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
