import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompileResult, Project } from "~/adapters/types";

const h = vi.hoisted(() => ({
  sharePdf: vi.fn(async () => {}),
  exportProjectZip: vi.fn(async () => "/work/thesis/.typeward/source.zip"),
  exportFile: vi.fn(async () => true),
}));

vi.mock("~/ipc", async () => (await import("~/test/ipc-mock")).ipcMock(h));
vi.mock("~/lib/platform", async (original) => ({
  ...(await original<object>()),
  isTauriAndroid: () => true,
}));
vi.mock("~/lib/toast", () => ({ notifyInfo: vi.fn(), notifySuccess: vi.fn() }));
vi.mock("~/lib/telemetry", () => ({ recordError: vi.fn() }));

import { setCompileRunners } from "~/commands/compile-runner";
import { setCompileState, setLastResult, setProject } from "~/stores/editor-store";
import { exportProject } from "./export-project";

const PDF = "/work/thesis/main.pdf";
const built = (over: Partial<CompileResult> = {}): CompileResult => ({
  ok: true,
  outputPath: PDF,
  diagnostics: [],
  log: "",
  durationMs: 1,
  ...over,
});
const compile = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  setCompileRunners({ compile, syncForward: () => {}, draftChapter: () => {} });
  setProject({
    name: "thesis",
    rootPath: "/work/thesis",
    rootFile: "main.tex",
    format: "latex",
  } as Project);
  setCompileState("ok");
  setLastResult(built());
});

describe("exporting the PDF", () => {
  it("hands out the PDF of the last build", async () => {
    expect(await exportProject("share", PDF)).toBe(true);
    expect(compile).not.toHaveBeenCalled();
    expect(h.sharePdf).toHaveBeenCalledWith("/work/thesis", "main.pdf", "thesis.pdf");
  });

  it("compiles the whole document first when there is only a drafted chapter", async () => {
    setLastResult(built({ chapterOnly: true }));
    compile.mockImplementation(async () => {
      expect(h.sharePdf).not.toHaveBeenCalled();
      setLastResult(built());
    });
    expect(await exportProject("share", PDF)).toBe(true);
    expect(compile).toHaveBeenCalledOnce();
    expect(h.sharePdf).toHaveBeenCalledOnce();
  });

  it("hands out nothing when the whole document does not compile", async () => {
    setLastResult(built({ chapterOnly: true }));
    compile.mockImplementation(async () => {
      setLastResult(built({ ok: false }));
      setCompileState("error");
    });
    await expect(exportProject("pdf", PDF)).rejects.toThrow("nothing was exported");
    expect(h.exportFile).not.toHaveBeenCalled();
  });

  it("does not compile for the sources", async () => {
    setLastResult(built({ chapterOnly: true }));
    expect(await exportProject("zip", PDF)).toBe(true);
    expect(compile).not.toHaveBeenCalled();
  });
});
