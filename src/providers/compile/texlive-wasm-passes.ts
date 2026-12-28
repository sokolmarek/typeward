import type { RunResult } from "@typeward/texlive-wasm";

export type Files = Map<string, Uint8Array>;

/** What one compile leaves for the next, so that a small edit takes one run. */
export interface Carry {
  /** The .aux, .toc, .bbl and other files that TeX reads back. */
  files: Files;
  /** Input of the last run of each tool, to skip a run that changes nothing. */
  toolInputs: Map<string, string>;
}

export const emptyCarry = (): Carry => ({ files: new Map(), toolInputs: new Map() });

export interface Tools {
  tex(files: Files, pass: number): Promise<RunResult>;
  bibtex(aux: string, files: Files): Promise<RunResult>;
  biber(job: string, files: Files): Promise<RunResult>;
  makeindex(idx: string, files: Files): Promise<RunResult>;
}

export interface Outcome {
  exitCode: number;
  pdf?: Uint8Array;
  synctex?: Uint8Array;
  /** The log of the last TeX run. */
  log: string;
  /** What the bibliography and index programs wrote. */
  toolLog: string;
  carry: Carry;
}

/** Four runs settle a document with a bibliography, an index and a list of
 *  contents that moves the pages. */
const MAX_PASSES = 5;

/** Written for other programs or for people. TeX does not read them back. */
const NOT_READ_BACK = /\.(log|pdf|synctex\.gz|blg|ilg|bcf|run\.xml|idx)$|^missfont\.log$/;

const text = (bytes: Uint8Array | undefined): string =>
  bytes ? new TextDecoder().decode(bytes) : "";

/** The lines of an .aux file that BibTeX looks at. */
const BIB_LINES = /^\\(?:citation|bibdata|bibstyle|@input)\{.*$/gm;

/** The .aux files that ask for a bibliography. The ones a main file pulls in
 *  belong to its run. */
function bibliographyJobs(carry: Carry): { aux: string; input: string }[] {
  const all = [...carry.files].filter(([path]) => path.endsWith(".aux"));
  const lines = new Map(all.map(([path, bytes]) => [path, (text(bytes).match(BIB_LINES) ?? []).join("\n")]));
  const included = new Set(
    [...lines.values()].flatMap((l) => [...l.matchAll(/@input\{([^}]+)\}/g)].map((m) => m[1])),
  );
  return [...lines.keys()]
    .filter((path) => !included.has(path))
    .map((path) => {
      const input = [...lines].filter(([p]) => p === path || included.has(p));
      return { aux: path, input: input.map(([, l]) => l).join("\n") };
    })
    .filter(({ input }) => input.includes("\\bibdata{"));
}

/** A control file as far as Biber is concerned. Once biblatex knows the entries
 *  it lists some citations a second time, which gives the same bibliography. */
function biberInput(control: string): string {
  const cited = new Set<string>();
  return control
    .split("\n")
    .map((line) => {
      if (line.includes("<bcf:section ")) cited.clear();
      const key = /<bcf:citekey [^>]*>(.*)<\/bcf:citekey>/.exec(line)?.[1];
      if (key === undefined) return line;
      if (cited.has(key)) return "";
      cited.add(key);
      return `cites ${key}`;
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Runs TeX, the bibliography tools and makeindex until nothing changes any
 * more. `sourceStamp` identifies the state of the project's .bib and .bst files.
 */
export async function runPasses(
  job: string,
  sources: Files,
  sourceStamp: string,
  previous: Carry,
  tools: Tools,
): Promise<Outcome> {
  let carry: Carry = { files: new Map(previous.files), toolInputs: new Map(previous.toolInputs) };
  let toolLog = "";
  /** Inputs that failed, to run a program on them once per compile. The next
   *  compile runs it again, so that its errors are shown again. */
  const failed = new Map<string, string>();
  let last: RunResult;

  for (let pass = 1; ; pass++) {
    last = await tools.tex(new Map([...sources, ...carry.files]), pass);
    const pdf = last.outputs.get(`${job}.pdf`);
    if (!pdf && pass === 1 && carry.files.size > 0) {
      // The files of the last compile can be what breaks this one, for example
      // after a package that wrote into them is gone. A later run breaks on what
      // this compile made, such as a bibliography with a stray `&`, and starting
      // over would hide that error behind a PDF without the bibliography.
      carry = emptyCarry();
      continue;
    }
    let changed = false;
    for (const [path, bytes] of last.outputs) {
      if (NOT_READ_BACK.test(path)) continue;
      carry.files.set(path, bytes);
      changed = true;
    }
    if (!pdf || pass >= MAX_PASSES) break;

    /** Runs a tool when its input changed, and keeps the file it makes. */
    const runTool = async (
      name: string,
      input: string,
      run: (files: Files) => Promise<RunResult>,
      output: string,
    ) => {
      if (carry.toolInputs.get(name) === input || failed.get(name) === input) return;
      const files = new Map([...sources, ...carry.files, ...last.outputs]);
      files.delete(output);
      files.delete(`${job}.pdf`);
      const result = await run(files);
      toolLog += `${name}\n${result.log || result.stdout + result.stderr}\n`;
      const made = result.outputs.get(output);
      // One is a warning. Beyond that BibTeX can still have made a usable list,
      // but an empty one stops LaTeX, and none may replace a list that the
      // project brought along.
      if (result.exitCode > 1) {
        carry.toolInputs.delete(name);
        failed.set(name, input);
        if (sources.has(output) || !text(made).includes("\\bibitem")) return;
      } else {
        carry.toolInputs.set(name, input);
      }
      if (!made?.length) return;
      if (text(made) === text(carry.files.get(output))) return;
      carry.files.set(output, made);
      changed = true;
    };

    const control = last.outputs.get(`${job}.bcf`);
    if (control) {
      await runTool(
        `biber ${job}`,
        biberInput(text(control)) + sourceStamp,
        (files) => tools.biber(job, files),
        `${job}.bbl`,
      );
    } else {
      for (const { aux, input } of bibliographyJobs(carry)) {
        if (!input.includes("\\citation{")) {
          // BibTeX would make an empty list, which LaTeX stops at. A document
          // that cites nothing yet has no use for the old one either.
          carry.toolInputs.delete(`bibtex ${aux}`);
          if (carry.files.delete(aux.replace(/\.aux$/, ".bbl"))) changed = true;
          continue;
        }
        await runTool(
          `bibtex ${aux}`,
          input + sourceStamp,
          (files) => tools.bibtex(aux, files),
          aux.replace(/\.aux$/, ".bbl"),
        );
      }
    }
    for (const [path, bytes] of last.outputs) {
      if (!path.endsWith(".idx") || bytes.length === 0) continue;
      await runTool(
        `makeindex ${path}`,
        text(bytes),
        (files) => tools.makeindex(path, files),
        path.replace(/\.idx$/, ".ind"),
      );
    }
    if (!changed) break;
  }

  return {
    exitCode: last.exitCode,
    pdf: last.outputs.get(`${job}.pdf`),
    synctex: last.outputs.get(`${job}.synctex.gz`),
    log: last.log,
    toolLog,
    carry,
  };
}
