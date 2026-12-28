import type { RunResult } from "@typeward/texlive-wasm";
import { gunzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "~/adapters/types";
import { COMPILE_CANCELLED, beginCompileAttempt, cancelCompile } from "~/commands/compile-runner";

const mocks = vi.hoisted(() => ({
  latexProjectFiles: vi.fn(),
  latexPackagesStatus: vi.fn(),
  latexPackagesNeeded: vi.fn(),
  latexPackagesRead: vi.fn(),
  writeProjectBinaryFile: vi.fn(),
  parseLatexLog: vi.fn(),
  compileCancel: vi.fn(),
  runTex: vi.fn(),
  runTool: vi.fn(),
  offerLatexPackages: vi.fn(),
}));

vi.mock("~/ipc", () => mocks);
vi.mock("~/stores/latex-packages-store", () => ({ offerLatexPackages: mocks.offerLatexPackages }));
vi.mock("./texlive-wasm-engine", () => ({
  runTex: mocks.runTex,
  runTool: mocks.runTool,
  dropEngine: vi.fn(),
}));

const { compileWithTexliveWasm } = await import("./texlive-wasm-provider");

const bytes = (s: string) => new TextEncoder().encode(s);
const run = (outputs: Record<string, string>, over: Partial<RunResult> = {}): RunResult => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  outputs: new Map(Object.entries(outputs).map(([path, s]) => [path, bytes(s)])),
  log: "",
  durationMs: 1,
  lazyTds: false,
  ...over,
});

let counter = 0;
/** A project of its own per test, because the provider remembers the last one. */
const project = (build?: Project["build"]): Project =>
  ({
    name: "thesis",
    rootPath: `/projects/${counter++}`,
    rootFile: "main.tex",
    format: "latex",
    build,
  }) as Project;

beforeEach(() => {
  vi.resetAllMocks();
  beginCompileAttempt();
  mocks.latexProjectFiles.mockResolvedValue({
    files: [{ path: "main.tex", stamp: "1", bytes: bytes("text") }],
    leftOut: [],
  });
  mocks.latexPackagesStatus.mockResolvedValue({ installed: false });
  mocks.latexPackagesNeeded.mockResolvedValue([]);
  mocks.parseLatexLog.mockResolvedValue([]);
  mocks.runTex.mockResolvedValue(run({ "main.pdf": "%PDF", "main.synctex": "sync" }));
});

describe("compileWithTexliveWasm", () => {
  it("saves the PDF and its SyncTeX file where the desktop puts them", async () => {
    const p = project();
    const result = await compileWithTexliveWasm(p);
    expect(result).toMatchObject({ ok: true, outputPath: `${p.rootPath}/main.pdf` });
    expect(mocks.writeProjectBinaryFile.mock.calls.map(([, path]) => path)).toEqual([
      "main.pdf",
      "main.synctex.gz",
    ]);
    const saved = mocks.writeProjectBinaryFile.mock.calls[1][2] as Uint8Array;
    expect(gunzipSync(saved).toString()).toBe("sync");
  });

  it("does not pass on a PDF that would close the app", async () => {
    const done = run({ "main.pdf": "" });
    done.outputs.set("main.pdf", new Uint8Array(65 * 1024 * 1024));
    mocks.runTex.mockResolvedValue(done);
    const result = await compileWithTexliveWasm(project());
    expect(result.ok).toBe(false);
    expect(result.diagnostics.at(-1)?.message).toContain("The PDF has 68\u00a0MB");
    expect(mocks.writeProjectBinaryFile).not.toHaveBeenCalled();
  });

  it("ends when it is stopped while the backend still looks for packages", async () => {
    mocks.latexPackagesStatus.mockResolvedValue({ installed: true });
    mocks.latexPackagesNeeded.mockReturnValue(new Promise(() => {}));
    const compiling = compileWithTexliveWasm(project());
    await vi.waitFor(() => expect(mocks.latexPackagesNeeded).toHaveBeenCalled());
    void cancelCompile();
    await expect(compiling).rejects.toBeDefined();
  });

  it("names a file that is too large to compile with", async () => {
    mocks.latexProjectFiles.mockResolvedValue({
      files: [{ path: "main.tex", stamp: "1", bytes: bytes("text") }],
      leftOut: [{ path: "scan.pdf", size: 80_000_000, tooMany: false }],
    });
    const { diagnostics } = await compileWithTexliveWasm(project());
    expect(diagnostics[0].message).toContain("scan.pdf (80\u00a0MB)");
    expect(diagnostics[0].severity).toBe("warning");
  });

  it("says why instead of calling a file missing that it left out itself", async () => {
    mocks.latexProjectFiles.mockResolvedValue({
      files: [{ path: "main.tex", stamp: "1", bytes: bytes("text") }],
      leftOut: ["pics/huge.csv", "pics/huge.jpg"].map((path) => ({
        path,
        size: 70_000_000,
        tooMany: false,
      })),
    });
    mocks.runTex.mockResolvedValue(run({}, { exitCode: 1 }));
    mocks.parseLatexLog.mockResolvedValue([
      {
        severity: "error",
        message: "Package pdftex.def Error: File `pics/huge' not found: using draft setting.",
        file: "main.tex",
        line: 3,
      },
    ]);
    const { diagnostics } = await compileWithTexliveWasm(project());
    expect(diagnostics.map((d) => d.severity)).toEqual(["error", "warning"]);
    expect(diagnostics[0].line).toBe(3);
    expect(diagnostics[0].message).toContain("pics/huge.jpg (70\u00a0MB) was left out");
  });

  it("gives too many files as the cause when TeX names none", async () => {
    mocks.latexProjectFiles.mockResolvedValue({
      files: [{ path: "main.tex", stamp: "1", bytes: bytes("text") }],
      leftOut: ["a.csv", "b.csv"].map((path) => ({ path, size: 1, tooMany: true })),
    });
    mocks.runTex.mockResolvedValue(run({}, { exitCode: 1 }));
    const { diagnostics } = await compileWithTexliveWasm(project());
    expect(diagnostics.map((d) => d.severity)).toEqual(["error", "warning"]);
    expect(diagnostics[0].message).toContain("a.csv was left out, because a tablet can compile with at most 5,000 files");
  });

  it("fetches a large project in several answers", async () => {
    mocks.latexProjectFiles
      .mockResolvedValueOnce({
        files: [{ path: "main.tex", stamp: "1", bytes: bytes("text") }],
        leftOut: [],
        more: true,
      })
      .mockResolvedValueOnce({
        files: [
          { path: "main.tex", stamp: "1" },
          { path: "a.png", stamp: "2", bytes: bytes("image") },
        ],
        leftOut: [],
        more: false,
      });
    await compileWithTexliveWasm(project());
    expect(mocks.latexProjectFiles.mock.calls[1][2]).toEqual({ "main.tex": "1" });
    const files = mocks.runTex.mock.lastCall?.[1] as Map<string, Uint8Array>;
    expect([...files.keys()]).toEqual(["main.tex", "a.png"]);
    expect(mocks.runTex.mock.lastCall?.[0]).toContain("-8bit");
  });

  it("keeps the last PDF when a compile fails", async () => {
    mocks.runTex.mockResolvedValue(run({}, { exitCode: 1 }));
    const result = await compileWithTexliveWasm(project());
    expect(result).toMatchObject({ ok: false, outputPath: undefined });
    expect(mocks.writeProjectBinaryFile).not.toHaveBeenCalled();
  });

  it("gives Biber a name without accents and puts the list where LaTeX looks", async () => {
    mocks.runTex.mockImplementation(async (_args, files: Map<string, Uint8Array>) =>
      run({ "práce.pdf": "%PDF", "práce.bcf": "<bcf/>" }, { log: [...files.keys()].join() }),
    );
    mocks.runTool.mockResolvedValue(run({ "biber.bbl": "entries" }));
    const { log } = await compileWithTexliveWasm({ ...project(), rootFile: "práce.tex" });
    const [id, args, files] = mocks.runTool.mock.calls[0] as [string, string[], Map<string, Uint8Array>];
    expect([id, args.at(-1)]).toEqual(["biber", "biber"]);
    expect(files.has("biber.bcf")).toBe(true);
    expect(log).toContain("práce.bbl");
  });

  it("offers the packages when a document needs one", async () => {
    mocks.runTex.mockResolvedValue(run({}, { exitCode: 1 }));
    mocks.parseLatexLog.mockResolvedValue([
      {
        severity: "error",
        message: "LaTeX Error: File `beamer.cls' not found.",
        file: "main.tex",
        line: 1,
        source: "compile",
      },
    ]);
    const p = project();
    await compileWithTexliveWasm(p);
    await compileWithTexliveWasm(p);
    expect(mocks.offerLatexPackages).toHaveBeenCalledTimes(1);
  });

  it("looks missing files up in the packages and runs again", async () => {
    mocks.latexPackagesStatus.mockResolvedValue({ installed: true });
    mocks.latexPackagesNeeded.mockImplementation(async (_root, _main, missing: string[]) =>
      missing.includes("ptmr7t") ? ["tex/a.sty", "fonts/ptmr7t.tfm"] : ["tex/a.sty"],
    );
    mocks.runTex
      .mockResolvedValueOnce(run({}, { exitCode: 1, log: "! Font OT1=ptmr7t at 10pt not loadable: Metric" }))
      .mockResolvedValue(run({ "main.pdf": "%PDF" }));
    expect((await compileWithTexliveWasm(project())).ok).toBe(true);
    expect(mocks.runTex.mock.calls[0][2]).toEqual(["tex/a.sty"]);
    expect(mocks.runTex.mock.calls[1][2]).toEqual(["tex/a.sty", "fonts/ptmr7t.tfm"]);
  });

  it("sends only changed files over the bridge again", async () => {
    const p = project();
    await compileWithTexliveWasm(p);
    mocks.latexProjectFiles.mockResolvedValue({
      files: [{ path: "main.tex", stamp: "1" }],
      leftOut: [],
    });
    await compileWithTexliveWasm(p);
    expect(mocks.latexProjectFiles.mock.lastCall?.[2]).toEqual({ "main.tex": "1" });
    const files = mocks.runTex.mock.lastCall?.[1] as Map<string, Uint8Array>;
    expect(new TextDecoder().decode(files.get("main.tex"))).toBe("text");
  });

  describe("for one chapter", () => {
    const argsOfRun = (n: number): string[] => mocks.runTex.mock.calls.at(n)![0];

    it("runs TeX once with the numbers of the last full compile, and keeps those", async () => {
      const p = project();
      const pdf = { "main.pdf": "%PDF" };
      mocks.runTex.mockResolvedValue(run({ ...pdf, "main.aux": "whole", "main.toc": "whole" }));
      expect((await compileWithTexliveWasm(p)).chapterOnly).toBeUndefined();
      const full = mocks.runTex.mock.calls.length;

      mocks.runTex.mockResolvedValue(run({ ...pdf, "main.aux": "part", "main.toc": "part" }));
      const draft = await compileWithTexliveWasm(p, ["chapters/ch02"]);
      expect(draft).toMatchObject({ ok: true, chapterOnly: true });
      expect(mocks.runTex).toHaveBeenCalledTimes(full + 1);
      expect(argsOfRun(-1).slice(-2)).toEqual([
        "-jobname=main",
        "\\includeonly{chapters/ch02}\\input{main.tex}",
      ]);

      await compileWithTexliveWasm(p);
      const read = mocks.runTex.mock.calls[full + 1][1] as Map<string, Uint8Array>;
      expect(new TextDecoder().decode(read.get("main.toc"))).toBe("whole");
    });

    it("compiles the whole document while there is nothing to take numbers from", async () => {
      const result = await compileWithTexliveWasm(project(), ["chapters/ch02"]);
      expect(result.chapterOnly).toBeUndefined();
      expect(argsOfRun(0).at(-1)).toBe("main.tex");
    });

    it("puts no name into TeX code that would be more than a name there", async () => {
      const p = project();
      mocks.runTex.mockResolvedValue(run({ "main.pdf": "%PDF", "main.aux": "whole" }));
      await compileWithTexliveWasm(p);
      const result = await compileWithTexliveWasm(p, ["a}\\input{secret"]);
      expect(result.chapterOnly).toBeUndefined();
      expect(argsOfRun(-1).at(-1)).toBe("main.tex");
    });
  });

  it("says that a XeLaTeX project was compiled with pdfLaTeX", async () => {
    const { diagnostics } = await compileWithTexliveWasm(project({ engine: "xelatex" }));
    expect(diagnostics[0]).toMatchObject({ severity: "warning" });
    expect(diagnostics[0].message).toContain("XeLaTeX");
  });

  it("ends as a stopped compile when the user stops it", async () => {
    // Older versions of iPadOS do not have it.
    vi.stubGlobal("AbortSignal", { any: undefined });
    beginCompileAttempt();
    mocks.runTex.mockImplementation(
      (_args, _files, _paths, _read, signal: AbortSignal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    );
    const compiling = compileWithTexliveWasm(project());
    await vi.waitFor(() => expect(mocks.runTex).toHaveBeenCalled());
    await cancelCompile();
    await expect(compiling).rejects.toBe(COMPILE_CANCELLED);
    vi.unstubAllGlobals();
  });
});
