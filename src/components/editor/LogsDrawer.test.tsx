import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompileResult, Diagnostic } from "~/adapters/types";

const out = vi.hoisted(() => ({
  copied: [] as string[],
  saved: [] as [string, string][],
  exported: [] as [string, string][],
}));
vi.mock("~/ipc", async () => {
  const { ipcMock } = await import("~/test/ipc-mock");
  return ipcMock({
    saveSettings: async () => {},
    exportText: async (text, name) => {
      out.exported.push([name, text]);
      return true;
    },
  });
});
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: async (text: string) => void out.copied.push(text),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: async (o: { defaultPath: string }) => `/out/${o.defaultPath}`,
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeFile: async (path: string, bytes: Uint8Array) =>
    void out.saved.push([path, new TextDecoder().decode(bytes)]),
}));

import { LogsDrawer, LogsView } from "./LogsDrawer";
import {
  resetCompileState,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import { setLanguage } from "~/i18n";
import { stepToProblem } from "~/lib/problem-nav";
import { requestLogsTab } from "~/stores/ui-store";

const diagnostic = (over: Partial<Diagnostic>): Diagnostic => ({
  severity: "error",
  file: "main.tex",
  line: 3,
  message: "Undefined control sequence.",
  source: "compile",
  scope: "project",
  ...over,
});

const finish = (state: "ok" | "error", over: Partial<CompileResult>) => {
  setLastResult({ ok: state === "ok", diagnostics: [], log: "", durationMs: 1, ...over });
  setCompileState(state);
};

beforeEach(() => {
  out.copied = [];
  out.saved = [];
  out.exported = [];
  resetCompileState();
  setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "Thesis" });
  // jsdom has no layout.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("the logs panel", () => {
  it("says that a build with warnings went well where its errors would be", () => {
    finish("ok", { diagnostics: [diagnostic({ severity: "warning" })], durationMs: 1511 });
    const { container } = render(() => <LogsDrawer onClose={() => {}} />);
    fireEvent.click(container.querySelector("#logs-tab-errors")!);
    expect(container.querySelector('[role="tabpanel"]')!.textContent).toContain("1.5 s");
  });

  it("opens on the errors after a failed build and explains them", () => {
    finish("error", { diagnostics: [diagnostic({ context: "see \\includegraphics" })] });
    const { container } = render(() => <LogsView />);
    const text = container.textContent;
    expect(text).toContain("Undefined control sequence.");
    expect(text).toContain("see \\includegraphics");
    expect(text).toContain("add \\usepackage{graphicx} before \\begin{document}");
  });

  it("shows what Typeward itself found in the language of the user", async () => {
    const own = "Stale auxiliary files are blocking this build (often after changing the bibliography setup). Use Clean auxiliary files in the build menu, then compile again.";
    finish("error", { diagnostics: [diagnostic({ message: own }), diagnostic({})] });
    const { container } = render(() => <LogsView />);
    expect(container.textContent).toContain(own);
    await setLanguage("cs");
    expect(container.textContent).not.toContain("auxiliary");
    expect(container.textContent).toContain("Undefined control sequence.");
    await setLanguage("en");
  });

  it("marks the problem the editor went to", () => {
    const second = diagnostic({ line: 9, message: "Missing $ inserted." });
    finish("error", { diagnostics: [diagnostic({}), second] });
    const { container } = render(() => <LogsView />);
    stepToProblem(-1);
    const current = container.querySelectorAll('[aria-current="true"]');
    expect(current.length).toBe(1);
    expect(current[0].textContent).toContain("Missing $ inserted.");
  });

  it("copies and saves the whole log, not the part on screen", async () => {
    const log = Array.from({ length: 6000 }, (_, i) => `line ${i}`).join("\n");
    finish("ok", { log });
    const { getByText, queryByText } = render(() => <LogsDrawer onClose={() => {}} />);
    requestLogsTab("all");
    expect(queryByText("line 0")).toBeNull();
    getByText("1,000 earlier lines hidden. Copy or save the log to see all of it.");
    fireEvent.click(getByText("Copy full log"));
    await waitFor(() => expect(out.copied).toEqual([log]));
    fireEvent.click(getByText("Save log…"));
    await waitFor(() => expect(out.saved).toEqual([["/out/Thesis-build.log", log]]));
  });

  it("saves the log through the backend on Android, where a picked place has no path", async () => {
    const agent = vi.spyOn(globalThis.navigator, "userAgent", "get");
    agent.mockReturnValue("Mozilla/5.0 (Linux; Android 15)");
    finish("ok", { log: "all of it" });
    const { getByText } = render(() => <LogsDrawer onClose={() => {}} />);
    requestLogsTab("all");
    fireEvent.click(getByText("Save log…"));
    await waitFor(() => expect(out.exported).toEqual([["Thesis-build.log", "all of it"]]));
    expect(out.saved).toEqual([]);
    agent.mockRestore();
  });
});
