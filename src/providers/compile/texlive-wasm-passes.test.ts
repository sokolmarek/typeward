import type { RunResult } from "@typeward/texlive-wasm";
import { describe, expect, it, vi } from "vitest";
import { emptyCarry, runPasses, type Files, type Tools } from "./texlive-wasm-passes";

const bytes = (s: string) => new TextEncoder().encode(s);
const result = (outputs: Record<string, string>, exitCode = 0): RunResult => ({
  exitCode,
  stdout: "",
  stderr: "",
  outputs: new Map(Object.entries(outputs).map(([path, s]) => [path, bytes(s)])),
  log: "log",
  durationMs: 1,
  lazyTds: false,
});
const read = (files: Files, path: string) => {
  const found = files.get(path);
  return found ? new TextDecoder().decode(found) : undefined;
};

/** An engine that, like the real one, reports only files that changed. */
function tex(write: (files: Files) => Record<string, string>) {
  return vi.fn(async (files: Files) =>
    result(
      Object.fromEntries(
        Object.entries(write(files)).filter(
          ([path, s]) => path.endsWith(".pdf") || read(files, path) !== s,
        ),
      ),
    ),
  );
}

const tools = (over: Partial<Tools>): Tools => ({
  tex: tex(() => ({ "main.pdf": "%PDF" })),
  bibtex: vi.fn(async () => result({})),
  biber: vi.fn(async () => result({})),
  makeindex: vi.fn(async () => result({})),
  ...over,
});

const SOURCES: Files = new Map([["main.tex", bytes("text")]]);
const plain = () => tex(() => ({ "main.pdf": "%PDF", "main.aux": "\\relax" }));

describe("runPasses", () => {
  it("reads what a document wrote in a time that grows with its size only", async () => {
    const many = (s: string) => s.repeat(Math.ceil(3_000_000 / s.length));
    const started = performance.now();
    for (const s of ["<bcf:citekey ", "<bcf:citekey a>", "<bcf:citekey a></bcf:citekey>"]) {
      const run = tools({ tex: tex(() => ({ "main.pdf": "%PDF", "main.bcf": many(s) })) });
      await runPasses("main", SOURCES, "", emptyCarry(), run);
    }
    const aux = `\\bibdata{a}\n\\@input{${many("@input{")}`;
    const run = tools({ tex: tex(() => ({ "main.pdf": "%PDF", "main.aux": aux })) });
    await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("does not keep more for the next compile than a tablet has room for", async () => {
    const huge = "x".repeat(33 * 1024 * 1024);
    const run = tools({ tex: tex(() => ({ "main.pdf": "%PDF", "main.toc": huge })) });
    const outcome = await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(outcome.generated.has("main.toc")).toBe(true);
    expect(outcome.carry.files.size).toBe(0);
  });

  it("runs TeX until its files settle, and once when they have", async () => {
    const first = tools({ tex: plain() });
    const cold = await runPasses("main", SOURCES, "", emptyCarry(), first);
    expect(first.tex).toHaveBeenCalledTimes(2);

    const second = tools({ tex: plain() });
    const warm = await runPasses("main", SOURCES, "", cold.carry, second);
    expect(second.tex).toHaveBeenCalledTimes(1);
    expect(warm.pdf).toBeDefined();
  });

  it("makes the bibliography, and again only when it can change", async () => {
    const cite = () =>
      tex(() => ({ "main.pdf": "%PDF", "main.aux": "\\citation{a}\n\\bibdata{refs}\n\\bibstyle{plain}" }));
    const bibtex = vi.fn(async () => result({ "main.bbl": "entries" }));
    const cold = await runPasses("main", SOURCES, "refs 1", emptyCarry(), tools({ tex: cite(), bibtex }));
    expect(bibtex).toHaveBeenCalledTimes(1);
    expect(read(cold.carry.files, "main.bbl")).toBe("entries");

    await runPasses("main", SOURCES, "refs 1", cold.carry, tools({ tex: cite(), bibtex }));
    expect(bibtex).toHaveBeenCalledTimes(1);
    await runPasses("main", SOURCES, "refs 2", cold.carry, tools({ tex: cite(), bibtex }));
    expect(bibtex).toHaveBeenCalledTimes(2);
  });

  it("does without a bibliography while nothing is cited", async () => {
    const carry = emptyCarry();
    carry.files.set("main.bbl", bytes("entries"));
    const run = tools({ tex: tex(() => ({ "main.pdf": "%PDF", "main.aux": "\\bibdata{refs}" })) });
    const outcome = await runPasses("main", SOURCES, "", carry, run);
    expect(run.bibtex).not.toHaveBeenCalled();
    expect(outcome.carry.files.has("main.bbl")).toBe(false);
  });

  it("counts the citations of included chapters towards the main file", async () => {
    const bibtex = vi.fn(async () => result({}));
    await runPasses(
      "main",
      SOURCES,
      "",
      emptyCarry(),
      tools({
        tex: tex(() => ({
          "main.pdf": "%PDF",
          "main.aux": "\\@input{one.aux}\n\\bibdata{refs}",
          "one.aux": "\\citation{a}",
        })),
        bibtex,
      }),
    );
    expect(bibtex).toHaveBeenCalledTimes(1);
    expect(bibtex).toHaveBeenCalledWith("main.aux", expect.anything(), null);
  });

  it("uses Biber when biblatex asks for it, and makeindex for an index", async () => {
    const biber = vi.fn(async () => result({ "main.bbl": "entries" }));
    const makeindex = vi.fn(async () => result({ "main.ind": "words" }));
    const run = tools({
      tex: tex(() => ({ "main.pdf": "%PDF", "main.bcf": "<bcf/>", "main.idx": "\\indexentry{a}{1}" })),
      biber,
      makeindex,
    });
    const { carry } = await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(run.bibtex).not.toHaveBeenCalled();
    expect(biber).toHaveBeenCalledTimes(1);
    expect(makeindex).toHaveBeenCalledTimes(1);
    expect(read(carry.files, "main.ind")).toBe("words");
  });

  it("sorts by the language of the document, and again when that changes", async () => {
    const seen: (string | undefined)[] = [];
    const bibtex = vi.fn(async () => result({ "main.bbl": "entries" }));
    const makeindex = vi.fn(async (idx: string, files: Files) => {
      seen.push(read(files, idx));
      return result({ "main.ind": "words" });
    });
    const run = (language: string) => {
      const aux = `\\babel@aux{${language}}{}\n\\citation{a}\n\\bibdata{refs}\n\\bibstyle{plain}`;
      const idx = "\\indexentry{b}{1}\n\\indexentry{a}{1}";
      const made = { "main.pdf": "%PDF", "main.aux": aux, "main.idx": idx };
      return tools({ tex: tex(() => made), bibtex, makeindex });
    };
    const { carry } = await runPasses("main", SOURCES, "", emptyCarry(), run("english"));
    expect(bibtex).toHaveBeenLastCalledWith("main.aux", expect.anything(), null);
    expect(seen).toEqual(["\\indexentry{b}{1}\n\\indexentry{a}{1}"]);
    await runPasses("main", SOURCES, "", carry, run("czech"));
    expect(bibtex).toHaveBeenCalledTimes(2);
    expect(bibtex).toHaveBeenLastCalledWith("main.aux", expect.anything(), "cs");
    expect(seen[1]).toBe("\\indexentry{b000001@b}{1}\n\\indexentry{a000000@a}{1}");
  });

  it("does not run Biber again for a citation that is only listed twice", async () => {
    const cite = (order: number, key: string) =>
      `<bcf:citekey order="${order}" intorder="1">${key}</bcf:citekey>`;
    const biber = vi.fn(async () => result({ "main.bbl": "entries" }));
    const run = tools({
      tex: tex((files) => ({
        "main.pdf": "%PDF",
        "main.bcf": [
          '<bcf:section number="0">',
          cite(1, "a"),
          ...(files.has("main.bbl") ? [cite(2, "a"), cite(3, "b")] : [cite(2, "b")]),
          "</bcf:section>",
        ].join("\n"),
      })),
      biber,
    });
    await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(run.tex).toHaveBeenCalledTimes(2);
    expect(biber).toHaveBeenCalledTimes(1);
  });

  it("tries a failed bibliography again in the next compile, and leaves an empty one out", async () => {
    const cite = () =>
      tex(() => ({ "main.pdf": "%PDF", "main.aux": "\\citation{a}\n\\bibdata{refs}" }));
    const bibtex = vi.fn(async () => result({ "main.bbl": "\\begin{thebibliography}{}" }, 2));
    const run = () => tools({ tex: cite(), bibtex });
    const first = await runPasses("main", SOURCES, "", emptyCarry(), run());
    expect(first.carry.files.has("main.bbl")).toBe(false);
    expect(first.toolLog).toContain("bibtex main.aux");
    expect(bibtex).toHaveBeenCalledTimes(1);
    await runPasses("main", SOURCES, "", first.carry, run());
    expect(bibtex).toHaveBeenCalledTimes(2);
  });

  it("stops at a run without a PDF", async () => {
    const failing = vi.fn(async () => result({ "main.aux": "x" }, 1));
    const run = tools({ tex: failing });
    const outcome = await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(outcome).toMatchObject({ exitCode: 1, pdf: undefined });
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("starts afresh when the files of the last compile break this one", async () => {
    const run = tools({
      tex: vi.fn(async (files: Files) =>
        files.has("main.aux") ? result({}, 1) : result({ "main.pdf": "%PDF" }),
      ),
    });
    const stale = { files: new Map([["main.aux", bytes("\\gone")]]), toolInputs: new Map() };
    const outcome = await runPasses("main", SOURCES, "", stale, run);
    expect(outcome.pdf).toBeDefined();
    expect(outcome.carry.files.has("main.aux")).toBe(false);
  });

  it("reports a bibliography that LaTeX cannot read", async () => {
    const run = tools({
      tex: vi.fn(async (files: Files) =>
        read(files, "main.bbl")?.includes("&")
          ? { ...result({ "main.aux": "" }, 1), log: "! Misplaced alignment tab character &." }
          : result({ "main.pdf": "%PDF", "main.aux": "\\citation{a}\n\\bibdata{refs}" }),
      ),
      bibtex: vi.fn(async () => result({ "main.bbl": "\\bibitem{a} Research & Development" })),
    });
    const outcome = await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(outcome).toMatchObject({ exitCode: 1, pdf: undefined });
    expect(outcome.log).toContain("Misplaced alignment");
    expect(run.tex).toHaveBeenCalledTimes(2);
  });

  it("ends when a document never settles", async () => {
    let n = 0;
    const run = tools({ tex: vi.fn(async () => result({ "main.pdf": "%PDF", "main.aux": `${n++}` })) });
    await runPasses("main", SOURCES, "", emptyCarry(), run);
    expect(run.tex).toHaveBeenCalledTimes(5);
  });
});
