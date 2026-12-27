import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Files } from "./texlive-wasm-passes";

const createEngine = vi.hoisted(() => vi.fn());
vi.mock("@typeward/texlive-wasm", () => ({
  createEngine,
  createBundleFs: async () => ({ id: "bundlefs", list: () => [], read: () => null }),
}));

const RESULT = { exitCode: 0, log: "", stdout: "" };

function engine(run: () => Promise<unknown> = async () => RESULT) {
  let ready = true;
  return {
    run: vi.fn(run),
    isReady: () => ready,
    dispose: vi.fn(async () => {
      ready = false;
    }),
  };
}

const noFiles: Files = new Map();
const never = new AbortController().signal;
let runTex: (typeof import("./texlive-wasm-engine"))["runTex"];
const compile = (paths: string[] = [], signal = never) =>
  runTex(["main.tex"], noFiles, paths, async () => new Map(), signal);

beforeEach(async () => {
  vi.resetModules();
  createEngine.mockReset();
  ({ runTex } = await import("./texlive-wasm-engine"));
});

describe("runTex", () => {
  it("keeps the engine until a document needs files it does not have", async () => {
    const [first, second] = [engine(), engine()];
    createEngine.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await compile(["tex/a.sty"]);
    await compile(["tex/a.sty"]);
    expect(createEngine).toHaveBeenCalledTimes(1);

    await compile(["tex/a.sty", "tex/b.sty"]);
    expect(createEngine).toHaveBeenCalledTimes(2);
    expect(first.dispose).toHaveBeenCalled();
  });

  it("tries once more with a new engine when memory runs out", async () => {
    const full = () =>
      engine(async () => {
        throw Object.assign(new Error("full"), { name: "EngineOutOfMemoryError" });
      });
    createEngine.mockResolvedValueOnce(full()).mockResolvedValueOnce(engine());
    await expect(compile()).resolves.toBe(RESULT);

    vi.resetModules();
    ({ runTex } = await import("./texlive-wasm-engine"));
    createEngine.mockResolvedValue(full());
    await expect(compile()).rejects.toThrow("more memory");
  });

  it("says in plain words that the engine crashed", async () => {
    createEngine.mockResolvedValue(
      engine(async () => {
        throw Object.assign(new Error("Aborted(). Build with -sASSERTIONS for more info."), {
          name: "RuntimeError",
        });
      }),
    );
    await expect(compile()).rejects.toThrow("The LaTeX engine crashed");
  });

  it("keeps the start and the end of an endless log", async () => {
    const log = `first${"x".repeat(9_000_000)}last`;
    createEngine.mockResolvedValue(engine(async () => ({ ...RESULT, log })));
    const kept = (await compile()).log;
    expect(kept.length).toBeLessThan(5_000_000);
    expect(kept.startsWith("first") && kept.endsWith("last")).toBe(true);
  });

  it("does not start a run after Stop, and frees an engine that was still starting", async () => {
    const late = engine();
    let started = (_: unknown) => {};
    createEngine.mockReturnValue(new Promise((resolve) => (started = resolve)));
    const stop = new AbortController();
    const compiling = compile([], stop.signal);
    await vi.waitFor(() => expect(createEngine).toHaveBeenCalled());
    stop.abort("stopped");
    await expect(compiling).rejects.toBe("stopped");
    started(late);
    await vi.waitFor(() => expect(late.dispose).toHaveBeenCalled());
    expect(late.run).not.toHaveBeenCalled();
  });

  it("frees the engine when the app stays in the background, but not in a run", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    let finish = (_: unknown) => {};
    const slow = engine(() => new Promise((resolve) => (finish = resolve)));
    createEngine.mockResolvedValue(slow);
    const compiling = compile();
    await vi.waitFor(() => expect(slow.run).toHaveBeenCalled());

    vi.useFakeTimers();
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(60_000);
    expect(slow.dispose).not.toHaveBeenCalled();
    finish(RESULT);
    await compiling;
    vi.advanceTimersByTime(60_000);
    expect(slow.dispose).toHaveBeenCalled();
    vi.useRealTimers();
    hidden.mockRestore();
  });
});
