import type { CompileResult, Diagnostic, Project } from "~/adapters/types";
import { effectiveBuild } from "~/adapters/latex/build-config";
import { currentCompileSignal } from "~/commands/compile-runner";
import { t, tn } from "~/i18n";
import { number } from "~/i18n/format";
import * as ipc from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { appendLiveLog } from "~/stores/editor-store";
import { offerLatexPackages } from "~/stores/latex-packages-store";
import { dropEngine, runTex, runTool } from "./texlive-wasm-engine";
import { bibtexLocaleArgs } from "./texlive-wasm-language";
import {
  bibliographyErrors,
  explain,
  locateBibliographyErrors,
  missingNames,
} from "./texlive-wasm-log";
import { emptyCarry, runPasses, type Carry, type Files } from "./texlive-wasm-passes";

/** The limit the desktop engines have. */
const TIME_LIMIT_MINUTES = 10;
/** Each round costs a new engine, and most documents need none. */
const MAX_SEARCH_ROUNDS = 12;
/** A file crosses to the app's own side as one piece of text, a third longer than
 *  it is, and one that does not fit the memory for that closes the app. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** What the backend hands over at most. */
const MAX_PROJECT_FILES = 5000;
/** Enough to see what is wrong with a project. */
const MAX_LEFT_OUT_NOTES = 20;

/** What is kept in memory about the project compiled last. */
interface Session {
  key: string;
  sources: Map<string, { stamp: string; bytes: Uint8Array }>;
  carry: Carry;
  /** What the engine once asked for in vain. */
  asked: Set<string>;
  /** Whether the user was pointed to the packages. With compiling on every save,
   *  a message per compile would never leave the screen. */
  offered: boolean;
}
let session: Session | null = null;

const megabytes = (bytes: number) => `${number(Math.max(1, Math.round(bytes / 1e6)))}\u00a0MB`;

const problem = (
  project: Project,
  severity: Diagnostic["severity"],
  message: string,
  file = project.rootFile,
  line = 1,
): Diagnostic => ({ severity, message, file, line, source: "compile" });

/** Waits for the backend only as long as the compile is wanted. What was asked
 *  for goes on there and is ignored. */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

type LeftOut = ipc.LatexProjectFiles["leftOut"][number];

const whyLeftOut = ({ path, size, tooMany }: LeftOut): string =>
  tooMany
    ? t(
        "{file} was left out, because a tablet can compile with at most {most} files. Move files that the document does not need out of the project.",
        { file: path, most: number(MAX_PROJECT_FILES) },
      )
    : t(
        "{file} ({size}) was left out, because the files of this project need more memory than a tablet can use to compile. Smaller pictures help.",
        { file: path, size: megabytes(size) },
      );

/** Brings the session's files up to date and says which ones do not fit. */
async function readSources(
  project: Project,
  current: Session,
  signal: AbortSignal,
): Promise<LeftOut[]> {
  let listing: ipc.LatexProjectFiles;
  do {
    const known = Object.fromEntries([...current.sources].map(([path, f]) => [path, f.stamp]));
    listing = await unlessStopped(
      ipc.latexProjectFiles(project.rootPath, project.rootFile, known),
      signal,
    );
    const next: Session["sources"] = new Map();
    for (const { path, stamp, bytes } of listing.files) {
      next.set(path, { stamp, bytes: bytes ?? current.sources.get(path)!.bytes });
    }
    current.sources = next;
  } while (listing.more);

  return listing.leftOut;
}

/**
 * TeX reports a file that it did not get as missing, and looking for it would be
 * in vain. So the reason goes to that place, and `others` have none yet.
 */
function blameLeftOut(
  leftOut: LeftOut[],
  diagnostics: Diagnostic[],
): { diagnostics: Diagnostic[]; others: LeftOut[] } {
  const byName = new Map<string, LeftOut>();
  for (const file of leftOut) {
    // \includegraphics is the one that is used without an extension.
    byName.set(file.path.replace(/\.(pdf|png|jpe?g|eps|mps)$/i, ""), file);
  }
  for (const file of leftOut) byName.set(file.path, file);
  const named = new Set<LeftOut>();
  const explained = diagnostics.map((d) => {
    const missing = d.severity === "error" && /File [`']([^`']+)' not found/.exec(d.message)?.[1];
    const file = missing ? byName.get(missing) : undefined;
    if (!file) return d;
    named.add(file);
    return { ...d, message: whyLeftOut(file) };
  });
  return { diagnostics: explained, others: leftOut.filter((file) => !named.has(file)) };
}

function leftOutNotes(project: Project, others: LeftOut[], cause: boolean): Diagnostic[] {
  const notes = others.slice(0, MAX_LEFT_OUT_NOTES).map(whyLeftOut);
  if (others.length > notes.length) {
    notes.push(
      tn(
        others.length - notes.length,
        "{n} more file was left out.",
        "{n} more files were left out.",
      ),
    );
  }
  return notes.map((note, i) => problem(project, cause && i === 0 ? "error" : "warning", note));
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const { readable, writable } = new CompressionStream("gzip");
  const writer = writable.getWriter();
  const written = writer.write(bytes as Uint8Array<ArrayBuffer>).then(() => writer.close());
  const [compressed] = await Promise.all([new Response(readable).arrayBuffer(), written]);
  return new Uint8Array(compressed);
}

/** Whether a path means only itself inside TeX code. */
const isPlainTexName = (path: string): boolean => !/[{}$%#~^&"\\:\p{Cc}]/u.test(path);

/** Forgets everything the last compile left behind. */
export function forgetGeneratedFiles(): void {
  if (session) session.carry = emptyCarry();
}

/**
 * Compiles a LaTeX project with the engine that is part of the app. Tablets have
 * no TeX installation, and no way to run one.
 */
export async function compileWithTexliveWasm(
  project: Project,
  includeOnly?: string[],
): Promise<CompileResult> {
  const started = performance.now();
  const build = effectiveBuild(project);
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error(
          tn(
            TIME_LIMIT_MINUTES,
            "Compiling took longer than {n} minute and was stopped. Look for a macro that never ends.",
            "Compiling took longer than {n} minutes and was stopped. Look for a macro that never ends.",
          ),
        ),
      ),
    TIME_LIMIT_MINUTES * 60_000,
  );
  // Not AbortSignal.any, which iPadOS has only since 17.4.
  const userStop = currentCompileSignal();
  const stop = () => controller.abort(userStop?.reason);
  if (userStop?.aborted) stop();
  else userStop?.addEventListener("abort", stop, { once: true });

  try {
    const key = `${project.rootPath}\n${project.rootFile}`;
    if (session?.key !== key) {
      session = { key, sources: new Map(), carry: emptyCarry(), asked: new Set(), offered: false };
    }
    const current = session;
    const leftOut = await readSources(project, current, signal);
    const notes: Diagnostic[] = [];
    if (project.build?.engine === "xelatex" || project.build?.engine === "lualatex") {
      const engine = project.build.engine === "xelatex" ? "XeLaTeX" : "LuaLaTeX";
      notes.push(
        problem(
          project,
          "warning",
          t(
            "This project is set to {engine}, which does not run on tablets yet. It was compiled with pdfLaTeX instead, so it can look different.",
            { engine },
          ),
        ),
      );
    }

    const { installed } = await unlessStopped(ipc.latexPackagesStatus(), signal);
    const packagePaths = async (): Promise<string[]> =>
      installed
        ? unlessStopped(
            ipc.latexPackagesNeeded(project.rootPath, project.rootFile, [...current.asked]),
            signal,
          )
        : [];
    let paths = await packagePaths();
    const packagesUnder = (folder: string): Promise<Files> => {
      const wanted = paths.filter((path) => path.startsWith(folder));
      return wanted.length > 0 ? ipc.latexPackagesRead(wanted) : Promise.resolve(new Map());
    };

    const job = project.rootFile.replace(/^.*\//, "").replace(/\.[^.]*$/, "");
    const sources: Files = new Map([...current.sources].map(([path, f]) => [path, f.bytes]));
    const sourceStamp = [...current.sources]
      .filter(([path]) => /\.(bib|bst)$/i.test(path))
      .map(([path, f]) => `${path} ${f.stamp}`)
      .join("\n");
    let searching = false;
    // One chapter against the numbers and the bibliography of the last full
    // compile. Without one there is nothing to take them from.
    const chapters = includeOnly ?? [];
    const draft =
      chapters.length > 0 &&
      current.carry.files.size > 0 &&
      [project.rootFile, ...chapters].every(isPlainTexName);

    const outcome = await runPasses(job, sources, sourceStamp, current.carry, {
      async tex(files, pass) {
        for (let round = 1; ; round++) {
          appendLiveLog(`pdfLaTeX, run ${pass}\n`);
          // Without -8bit this engine writes every accented letter as `^^c3^^a9`,
          // and then BibTeX, Biber and makeindex find no such file, entry or word.
          const args = ["-interaction=nonstopmode", "-8bit"];
          // A run that looks for missing files goes on after the first one, to
          // report as many as it can.
          if (build.stopOnFirstError && !searching) args.push("-halt-on-error");
          // Below zero means without compression, which would take a fifth of each
          // run. The browser does it once, and faster.
          if (build.synctex) args.push("-synctex=-1");
          if (draft) {
            args.push(
              `-jobname=${job}`,
              `\\includeonly{${chapters.join(",")}}\\input{${project.rootFile}}`,
            );
          } else args.push(project.rootFile);
          const texPaths = paths.filter((path) => /^(tex|fonts)\//.test(path));
          const result = await runTex(args, files, texPaths, ipc.latexPackagesRead, signal);
          appendLiveLog(`${result.stdout}\n`);
          const missing = missingNames(result.log).filter((name) => !current.asked.has(name));
          if (!installed || missing.length === 0 || round > MAX_SEARCH_ROUNDS) return result;
          missing.forEach((name) => current.asked.add(name));
          const more = (await packagePaths()).filter((path) => !paths.includes(path));
          if (more.length === 0) return result;
          appendLiveLog(`Adding ${more.length} package files\n`);
          paths = [...paths, ...more];
          searching = true;
        }
      },
      once: draft,
      async bibtex(aux, files, locale) {
        appendLiveLog(`BibTeX ${aux}\n`);
        const args = [...bibtexLocaleArgs(locale), aux];
        return runTool("bibtexu", args, files, await packagesUnder("bibtex/"), signal);
      },
      async biber(name, files) {
        appendLiveLog(`Biber ${name}\n`);
        // It cannot open a file whose name on the command line has an accent.
        const renamed = new Map(files).set("biber.bcf", files.get(`${name}.bcf`)!);
        const args = ["/biber/bin/biber", "--noconf", "biber"];
        const result = await runTool("biber", args, renamed, new Map(), signal);
        const list = result.outputs.get("biber.bbl");
        if (list) result.outputs.set(`${name}.bbl`, list);
        return result;
      },
      async makeindex(idx, files) {
        appendLiveLog(`makeindex ${idx}\n`);
        return runTool("makeindex", [idx], files, await packagesUnder("makeindex/"), signal);
      },
    });
    signal.throwIfAborted();

    const tooLarge = (outcome.pdf?.length ?? 0) > MAX_OUTPUT_BYTES;
    if (tooLarge) {
      notes.push(
        problem(
          project,
          "error",
          t("The PDF has {size}, which is more than a tablet can show. Smaller pictures help.", {
            size: megabytes(outcome.pdf!.length),
          }),
        ),
      );
    }
    const ok = outcome.exitCode === 0 && outcome.pdf !== undefined && !tooLarge;
    // An unfinished run writes unfinished files, so the last good ones stay.
    // A draft writes the contents of one chapter, and the next full compile needs
    // those of the whole document.
    if (outcome.pdf && !draft) current.carry = outcome.carry;
    let outputPath: string | undefined;
    if (ok && outcome.pdf) {
      await ipc.writeProjectBinaryFile(project.rootPath, `${job}.pdf`, outcome.pdf);
      const synctex = outcome.synctex && (await gzip(outcome.synctex));
      if (synctex && synctex.length <= MAX_OUTPUT_BYTES) {
        await ipc.writeProjectBinaryFile(project.rootPath, `${job}.synctex.gz`, synctex);
      }
      outputPath = `${project.rootPath}/${job}.pdf`;
    }

    const parsed = locateBibliographyErrors(
      await ipc.parseLatexLog(outcome.log, project.rootFile, project.rootPath),
      outcome.log,
      outcome.generated,
      sources,
    );
    const fromTools = bibliographyErrors(outcome.toolLog).map(({ message, file, line }) =>
      problem(project, "error", message, sources.has(file) ? file : undefined, line),
    );
    const blamed = blameLeftOut(leftOut, [...parsed, ...fromTools]);
    const { diagnostics, needsMore } = explain(blamed.diagnostics, installed);
    // Without another error, the files that are not there are the likely cause.
    const cause = !ok && !tooLarge && !diagnostics.some((d) => d.severity === "error");
    if (needsMore && !current.offered) {
      current.offered = true;
      inBackground(offerLatexPackages());
    }
    return {
      ok,
      outputPath,
      diagnostics: [...diagnostics, ...leftOutNotes(project, blamed.others, cause), ...notes],
      log: `${outcome.log}\n${outcome.toolLog}`,
      durationMs: Math.round(performance.now() - started),
      chapterOnly: draft || undefined,
    };
  } catch (e) {
    signal.throwIfAborted();
    dropEngine();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
