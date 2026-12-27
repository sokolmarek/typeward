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
import {
  logsTabIntent,
  previewMode,
  resetProjectUi,
  setEditorLayout,
  setFocusMode,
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
