// Builds the pdfLaTeX format with the hyphenation patterns of every language,
// with the pdfTeX that the tablet apps ship. Only a format can hold patterns: a
// document cannot load them.

import { posix } from "node:path";
import { pathToFileURL } from "node:url";

/** The clock while the format is made. It ends up in the file, which has to have
 *  the same digest on every computer. */
const BUILD_TIME = Date.UTC(2024, 2, 1, 12);

const TREE = "/texmf-dist";
const INPUT = /^(tex\/(generic|latex|plain)|web2c|fonts\/tfm\/public\/(cm|amsfonts|latex-fonts|knuth))/;

async function withFixedClock(run) {
  const RealDate = globalThis.Date;
  const timeZone = process.env.TZ;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length > 0 ? args : [BUILD_TIME]));
    }
    static now() {
      return BUILD_TIME;
    }
  };
  process.env.TZ = "UTC";
  try {
    return await run();
  } finally {
    globalThis.Date = RealDate;
    if (timeZone === undefined) delete process.env.TZ;
    else process.env.TZ = timeZone;
  }
}

/** The format for the TeX files in `files`, made by the pdflatex.js at `engine`,
 *  and the paths of the files that TeX read for it. */
export async function buildFormat(engine, files) {
  const { default: createPdftex } = await import(pathToFileURL(engine).href);
  return withFixedClock(async () => {
    let output = "";
    const print = (line) => (output += `${line}\n`);
    const { FS, callMain } = await createPdftex({
      noInitialRun: true,
      thisProgram: "/bin/pdflatex",
      print,
      printErr: print,
    });
    const write = (path, body) => {
      FS.mkdirTree(posix.dirname(path));
      FS.writeFile(path, body);
    };
    for (const [path, body] of files) {
      if (INPUT.test(path) && !path.endsWith(".fmt")) write(`${TREE}/${path}`, body);
    }
    write("/bin/pdflatex", new Uint8Array());
    FS.mkdirTree("/work");
    FS.chdir("/work");
    const settings = {
      TEXMFCNF: `${TREE}/web2c`,
      TEXMF: TREE,
      TEXMFDIST: TREE,
      TEXINPUTS: `.;${TREE}/tex//`,
      TFMFONTS: `${TREE}/fonts/tfm//`,
      // Otherwise the log breaks its lines in the middle of file names.
      max_print_line: "2000",
    };
    let exitCode;
    try {
      exitCode = callMain([
        "-ini",
        "-etex",
        "-interaction=nonstopmode",
        "-jobname=pdflatex",
        "-output-format=dvi",
        "-translate-file=cp227.tcx",
        ...Object.entries(settings).map(([name, value]) => `-cnf-line=${name}=${value}`),
        `${TREE}/tex/latex/tex-ini-files/pdflatex.ini`,
      ]);
    } catch (e) {
      exitCode = e?.status ?? String(e);
    }
    const log = FS.analyzePath("/work/pdflatex.log").exists
      ? FS.readFile("/work/pdflatex.log", { encoding: "utf8" })
      : output;
    // pdfTeX writes a format even after errors, and says so only in its log.
    const errors = formatErrors(log);
    if (exitCode !== 0 || errors.length > 0) {
      throw new Error(
        `The LaTeX format could not be built (exit code ${exitCode}):\n${errors.join("\n") || log.slice(-2000)}`,
      );
    }
    return { format: Buffer.from(FS.readFile("/work/pdflatex.fmt")), read: filesRead(log) };
  });
}

/** The files that the log of a TeX run says were read, by their path in the tree. */
export const filesRead = (log) => [
  ...new Set(Array.from(log.matchAll(/\(\/texmf-dist\/([^\s()]+)/g), ([, path]) => path)),
];

/** The errors in the log of a TeX run, each with the line that follows it. */
export const formatErrors = (log) => log.match(/^! .*(?:\n.*)?/gm) ?? [];
