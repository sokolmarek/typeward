import { describe, expect, it } from "vitest";
import { compileQuery, findMatches, foldPage, matchRects, type TextRun } from "./page-text";

const line = (str: string) => ({ str, hasEOL: true });

/** The original text of every match, which is what a reader would see marked. */
function found(runs: { str: string; hasEOL?: boolean }[], query: string, matchCase = false) {
  const page = foldPage(runs);
  const re = compileQuery(query, matchCase);
  if (!re) return [];
  return findMatches(page.text, re).map(({ start, end }) => {
    let out = "";
    for (let i = start; i < end; i++) {
      const same = i > start && page.run[i] === page.run[i - 1];
      const from = same ? page.at[i - 1]! + 1 : page.at[i]!;
      out += runs[page.run[i]!]!.str.slice(from, page.at[i]! + 1);
    }
    return out;
  });
}

describe("search in page text", () => {
  it("ignores case until asked not to", () => {
    const runs = [line("Results and results")];
    expect(found(runs, "results")).toEqual(["Results", "results"]);
    expect(found(runs, "results", true)).toEqual(["results"]);
    expect(found(runs, "Results", true)).toEqual(["Results"]);
  });

  it("ignores accents on either side", () => {
    expect(found([line("Příliš žluťoučký kůň")], "zlutoucky kun")).toEqual(["žluťoučký kůň"]);
    expect(found([line("Poincare and Poincaré")], "Poincaré")).toEqual(["Poincare", "Poincaré"]);
    expect(found([line("Łódź, Ørsted")], "lodz")).toEqual(["Łódź"]);
    expect(found([line("Łódź, Ørsted")], "orsted", true)).toEqual([]);
    expect(found([line("Łódź, Ørsted")], "Orsted", true)).toEqual(["Ørsted"]);
  });

  it("finds a word whose accent is a glyph of its own", () => {
    expect(found([{ str: "Poincar" }, { str: "´" }, { str: "e" }, line(" map")], "poincaré map"))
      .toHaveLength(1);
  });

  it("finds a word whose grave accent is a glyph of its own", () => {
    // What LaTeX's default font encoding makes of "Voilà un" and "très".
    const runs = [{ str: "Voil`" }, { str: "a un tr`" }, line("es")];
    expect(found(runs, "voila un")).toHaveLength(1);
    expect(found(runs, "voilà")).toHaveLength(1);
    expect(found(runs, "très")).toHaveLength(1);
    // In a listing the same character is meant.
    expect(found([line("run `make` now")], "`make`")).toEqual(["`make`"]);
    expect(found([line("run `make`"), line("then")], "make` then")).toHaveLength(1);
  });

  it("matches ligatures, typographic quotes and dashes with plain typing", () => {
    expect(found([line("the ﬁrst eﬃcient “proof” doesn’t")], "first")).toEqual(["ﬁrst"]);
    expect(found([line("the ﬁrst eﬃcient “proof” doesn’t")], "efficient")).toEqual(["eﬃcient"]);
    expect(found([line("the ﬁrst eﬃcient “proof” doesn’t")], '"proof" doesn\'t')).toHaveLength(1);
    expect(found([line("pages 10–12")], "10-12")).toEqual(["10–12"]);
  });

  it("finds a phrase that runs over a line end", () => {
    expect(found([line("the main"), line("result of")], "main result")).toHaveLength(1);
    expect(found([{ str: "main " }, { str: "", hasEOL: true }, line("result")], "main result"))
      .toHaveLength(1);
  });

  it("finds a word split at a line end, and one that really has a hyphen", () => {
    expect(found([line("a con-"), line("vergence test")], "convergence")).toHaveLength(1);
    expect(found([line("state-of-"), line("the-art")], "state-of-the-art")).toHaveLength(1);
    expect(found([line("1998-"), line("2004")], "1998-2004")).toHaveLength(1);
    // A dash before a line end is not a split word.
    expect(found([line("it is -"), line("or was")], "- or")).toHaveLength(1);
  });

  it("takes the query literally", () => {
    expect(found([line("f(x) = [a+b]*")], "(x) = [a+b]*")).toHaveLength(1);
    expect(found([line("abc")], "a.c")).toEqual([]);
  });

  it("has nothing to look for in an empty query", () => {
    expect(compileQuery("", false)).toBeNull();
    expect(compileQuery("   ", false)).toBeNull();
    expect(compileQuery("\u0301", false)).toBeNull();
  });

  it("maps characters outside the basic plane", () => {
    expect(found([line("let 𝒳 and x")], "x")).toHaveLength(2);
    const page = foldPage([line("a\u{1F600}b")]);
    expect(page.run).toHaveLength(page.text.length);
    expect(page.at[page.text.indexOf("b")]).toBe(3);
  });
});

describe("where a match sits", () => {
  const place = {
    styles: { F1: { ascent: 0.7, descent: -0.2, fontFamily: "serif" } },
    // An 800 pt high page.
    toPage: (x: number, y: number) => [x, 800 - y],
    measure: (t: string) => t.length,
  };
  const run = (str: string, x: number, y: number, over: Partial<TextRun> = {}): TextRun => ({
    str,
    transform: [10, 0, 0, 10, x, y],
    width: str.length * 5,
    height: 10,
    fontName: "F1",
    hasEOL: false,
    ...over,
  });
  const rectsOf = (runs: TextRun[], query: string) => {
    const page = foldPage(runs);
    const [m] = findMatches(page.text, compileQuery(query, false)!);
    return matchRects(runs, page, m!, place);
  };

  it("covers the matched characters only", () => {
    expect(rectsOf([run("one two three", 100, 500)], "two")).toEqual([
      { left: 120, top: 293, width: 15, height: 9 },
    ]);
  });

  it("joins pieces of one line and keeps lines apart", () => {
    const runs = [
      run("main", 100, 500),
      run(" ", 120, 500),
      run("result", 125, 500, { hasEOL: true }),
      run("follows", 50, 488),
    ];
    expect(rectsOf(runs, "main result")).toEqual([
      { left: 100, top: 293, width: 55, height: 9 },
    ]);
    expect(rectsOf(runs, "result follows")).toEqual([
      { left: 125, top: 293, width: 30, height: 9 },
      { left: 50, top: 305, width: 35, height: 9 },
    ]);
  });

  it("follows text set sideways", () => {
    const [r] = rectsOf([run("rotated", 100, 500, { transform: [0, 10, -10, 0, 100, 500] })], "tate");
    // Reading upwards: the text runs along y, its height along x.
    expect(r!.width).toBeCloseTo(9);
    expect(r!.height).toBeCloseTo(20);
    expect(r!.top).toBeCloseTo(800 - 500 - 30);
  });
});
