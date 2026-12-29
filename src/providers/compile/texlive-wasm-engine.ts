import type { EngineConfig, EngineHandle, EngineId, RunResult, VfsBackend } from "@typeward/texlive-wasm";
import { t } from "~/i18n";
import type { Files } from "./texlive-wasm-passes";

/**
 * The engines and their files come from the app's own origin, because the CSP
 * allows a worker to load code from nowhere else. `vite.config.ts` puts them
 * into a tablet build.
 */
const asset = (path: string): string => new URL(`/texlive-wasm/${path}`, window.location.href).href;

const enginePath = (id: EngineId) => asset(`${id}/emscripten/${id}.wasm`);

/** What the desktop engines keep of a program's output. TeX sums its errors up at
 *  the end, and a macro that prints without end must not fill the memory. */
const KEPT_HEAD = 4 * 1024 * 1024;
const KEPT_TAIL = 256 * 1024;
const shortened = (output: string): string =>
  output.length <= KEPT_HEAD + KEPT_TAIL
    ? output
    : `${output.slice(0, KEPT_HEAD)}\n[...]\n${output.slice(-KEPT_TAIL)}`;

/**
 * `!!` says that the file index of the tree is complete, which it is. Without it
 * pdfTeX looks into each of two thousand folders for every optional file that
 * LaTeX asks about, and that is half the time of a compile.
 */
const SETTINGS = {
  TEXINPUTS: ".;!!/texmf-dist/tex//",
  TFMFONTS: "!!/texmf-dist/fonts/tfm//",
  VFFONTS: "!!/texmf-dist/fonts/vf//",
  T1FONTS: "!!/texmf-dist/fonts/type1//",
  ENCFONTS: "!!/texmf-dist/fonts/enc//",
  TEXFONTMAPS: "!!/texmf-dist/fonts/map//",
  // Otherwise TeX breaks the lines of its log in the middle of file names.
  max_print_line: "2000",
};

/** Long enough to look something up in another app and come back. */
const HIDDEN_BEFORE_DROP_MS = 60_000;

/** Fonts and classes that the package's own TeX tree lacks. */
async function extraFiles(): Promise<VfsBackend> {
  const { createBundleFs } = await import("@typeward/texlive-wasm");
  const bundle = await createBundleFs({ bundleUrl: asset("texmf-extra.tar") });
  return {
    ...bundle,
    // It answers with views into the archive, and a view takes the whole archive
    // with it to the worker, once for every file: three gigabytes in all.
    read: async (path) => (await bundle.read(path))?.slice() ?? null,
  };
}

const fromMemory = (files: Files): VfsBackend => ({
  id: "packages",
  list: () => [...files.keys()],
  read: (path) => files.get(path) ?? null,
});

/**
 * The pdfLaTeX engine stays loaded between compiles: starting it unpacks the
 * whole TeX tree and takes longer than compiling a short document. It holds
 * more than a hundred megabytes, so only one exists at a time.
 */
let live: { handle: EngineHandle; packages: Set<string> } | null = null;
let running = false;
let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
let watchingVisibility = false;

export function dropEngine(): void {
  const old = live;
  live = null;
  if (old) void old.handle.dispose().catch(() => {});
}

function dropWhenHidden(): void {
  if (watchingVisibility) return;
  watchingVisibility = true;
  const dropLater = () => {
    // A compile that the user left running in the background goes on.
    hiddenTimer = setTimeout(() => (running ? dropLater() : dropEngine()), HIDDEN_BEFORE_DROP_MS);
  };
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hiddenTimer);
    if (document.hidden) dropLater();
  });
}

async function create(id: EngineId, config: EngineConfig, signal: AbortSignal): Promise<EngineHandle> {
  const { createEngine } = await import("@typeward/texlive-wasm");
  signal.throwIfAborted();
  const starting = createEngine(id, { enginePath: enginePath(id), ...config });
  // The package cannot stop an engine that is still starting.
  return await new Promise((resolve, reject) => {
    const stop = () => {
      reject(signal.reason);
      void starting.then((handle) => handle.dispose()).catch(() => {});
    };
    signal.addEventListener("abort", stop, { once: true });
    starting
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

async function run(
  handle: EngineHandle,
  args: string[],
  files: Files,
  signal: AbortSignal,
): Promise<RunResult> {
  signal.throwIfAborted();
  try {
    const result = await handle.run({
      args,
      files: [...files].map(([path, content]) => ({ path, content })),
      lazyFetch: false,
      signal,
      env: SETTINGS,
    });
    result.log = shortened(result.log);
    result.stdout = shortened(result.stdout);
    return result;
  } catch (e) {
    // The package ends a stopped run with an error of its own.
    signal.throwIfAborted();
    // What WebAssembly says when a program crashes means nothing to a writer.
    if (e instanceof Error && e.name === "RuntimeError") {
      throw new Error(
        t(
          "The LaTeX engine crashed on this document. Look for a macro that never ends or prints without end.",
        ),
      );
    }
    throw e;
  }
}

/**
 * Runs pdfLaTeX with at least the package files at `paths` in reach. An engine
 * takes files only while it starts, so a new path means a new engine.
 */
export async function runTex(
  args: string[],
  files: Files,
  paths: string[],
  readPackages: (paths: string[]) => Promise<Files>,
  signal: AbortSignal,
): Promise<RunResult> {
  dropWhenHidden();
  for (let attempt = 1; ; attempt++) {
    if (!live?.handle.isReady() || paths.some((path) => !live?.packages.has(path))) {
      dropEngine();
      const packages = paths.length > 0 ? await readPackages(paths) : new Map();
      const handle = await create(
        "pdflatex",
        {
          bundleUrl: asset("texmf-core-pdflatex.tar.gz"),
          vfs: [await extraFiles(), fromMemory(packages)],
        },
        signal,
      );
      live = { handle, packages: new Set(paths) };
    }
    running = true;
    try {
      return await run(live.handle, args, files, signal);
    } catch (e) {
      signal.throwIfAborted();
      dropEngine();
      const outOfMemory = e instanceof Error && e.name === "EngineOutOfMemoryError";
      if (!outOfMemory) throw e;
      if (attempt > 1) {
        throw new Error(
          t("This document needs more memory than the app can use on this tablet."),
        );
      }
    } finally {
      running = false;
    }
  }
}

/** Runs one of the small tools in an engine of its own. */
export async function runTool(
  id: "bibtexu" | "makeindex" | "biber",
  args: string[],
  files: Files,
  packages: Files,
  signal: AbortSignal,
): Promise<RunResult> {
  const config: EngineConfig =
    id === "biber"
      ? { bundleUrl: asset("biber/emscripten/biber-vfs.tar.gz"), vfs: [] }
      : { bundleUrl: asset("texmf-tools.tar"), vfs: [fromMemory(packages)] };
  if (id === "bibtexu") config.icuDataUrl = asset("bibtexu/icu-collation.dat");
  const handle = await create(id, config, signal);
  try {
    return await run(handle, args, files, signal);
  } finally {
    void handle.dispose().catch(() => {});
  }
}
