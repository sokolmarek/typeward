import { describe, expect, it } from "vitest";
import { bibtexLocaleArgs, documentLocale, withSortKeys } from "./texlive-wasm-language";

describe("documentLocale", () => {
  it("takes the language that babel names first", () => {
    const aux = (...names: string[]) =>
      `\\relax\n${names.map((n) => `\\babel@aux{${n}}{}`).join("\n")}\n`;
    expect(documentLocale(aux("czech", "english"))).toBe("cs");
    expect(documentLocale(aux("brazilian"))).toBe("pt");
    expect(documentLocale(aux("english", "czech"))).toBeNull();
    expect(documentLocale(aux("esperanto"))).toBeNull();
    expect(documentLocale("\\relax\n")).toBeNull();
    expect(documentLocale("")).toBeNull();
  });

  it("goes by the contents where the Hungarian files are loaded", () => {
    const contents = (...names: string[]) =>
      names.map((n) => `\\@writefile{toc}{\\select@language{${n}} \\contentsline {x}}`).join("\n");
    expect(documentLocale(contents("english", "magyar", "magyar"))).toBe("hu");
    expect(documentLocale(contents("english", "hungarian"))).toBe("hu");
    expect(documentLocale(contents("ngerman", "ngerman", "magyar"))).toBe("de");
  });
});

describe("bibtexLocaleArgs", () => {
  it("names English too, because bibtexu would take the language of the tablet", () => {
    expect(bibtexLocaleArgs(null)).toEqual(["-l", "en", "-o", "en"]);
    expect(bibtexLocaleArgs("sv")).toEqual(["-l", "sv", "-o", "sv"]);
  });
});

describe("withSortKeys", () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const convert = (entries: string[], locale: string | null) =>
    new TextDecoder()
      .decode(
        withSortKeys(encode(entries.map((e, i) => `\\indexentry{${e}}{${i + 1}}`).join("\n")), locale),
      )
      .split("\n");
  /** The words in the order in which makeindex puts them, which goes by bytes. */
  const order = (words: string[], locale: string) =>
    convert(words, locale)
      .map((line) => /^\\indexentry\{(.+?)@(.+)\}\{\d+\}$/.exec(line)?.slice(1) ?? [])
      .sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map(([, word]) => word);

  it.each([
    ["cs", "auto cesta čas dům chata ihned řeka", "auto cesta čas dům chata ihned řeka"],
    ["sv", "ö z å a ä", "a z å ä ö"],
    ["hu", "zebra őr állat csík cukor", "állat cukor csík őr zebra"],
    ["uk", "яблуко їжак ґанок гора іній", "гора ґанок іній їжак яблуко"],
  ])("sorts words as in %s", (locale, words, sorted) => {
    expect(order(words.split(" "), locale)).toEqual(sorted.split(" "));
  });

  it("puts symbols first and starts a group for each letter", () => {
    const lines = convert(["čas", "cesta", "Ústí", "ulice", "7", "Cukr"], "cs");
    const groups = lines.map((line) => line.slice("\\indexentry{".length)[0]);
    expect(groups).toEqual(["b", "a", "c", "c", "*", "a"]);
  });

  it("keeps the first bytes in order when there are more letters than a to z", () => {
    const letters = Array.from({ length: 33 }, (_, i) => String.fromCodePoint(0x430 + i));
    const many = ["abcdefghijklmnopqrstuvwxyz".split(""), letters.slice(0, 32)].flat();
    expect(order(many, "ru")).toEqual([...many].sort(new Intl.Collator("ru").compare));
  });

  it("keeps levels, printed text, formats and quoted characters", () => {
    expect(convert(["auto!červené|(", "x@\\textbf{X}|see{y!z}", 'a"!b', '\\"a', "a\\!b"], "cs")).toEqual([
      expect.stringMatching(/^\\indexentry\{\w+@auto!\S\d+@červené\|\(\}\{1\}$/),
      expect.stringMatching(/^\\indexentry\{\w+@\\textbf\{X\}\|see\{y!z\}\}\{2\}$/),
      expect.stringMatching(/^\\indexentry\{\w+@a"!b\}\{3\}$/),
      expect.stringMatching(/^\\indexentry\{\*\d+@\\"a\}\{4\}$/),
      expect.stringMatching(/^\\indexentry\{\w+@a\\!\w+@b\}\{5\}$/),
    ]);
  });

  it("gives a word the same key each time, so that its pages stay together", () => {
    const [first, , last] = convert(["pes", "kočka", "pes"], "cs");
    expect(last.replace("{3}", "{1}")).toBe(first);
  });

  it("leaves everything as it is without a language or in an old encoding", () => {
    expect(convert(["b", "a"], null)).toEqual(["\\indexentry{b}{1}", "\\indexentry{a}{2}"]);
    const latin2 = new Uint8Array([...encode("\\indexentry{"), 0xe8, ...encode("as}{1}")]);
    expect(withSortKeys(latin2, "cs")).toBe(latin2);
    expect(new TextDecoder().decode(withSortKeys(encode("something else\n"), "cs"))).toBe("something else\n");
  });

  it("takes a time that grows with the size only", () => {
    const started = performance.now();
    for (const piece of ["!", "@", '"', "\\", "{", "}{", "\\indexentry{"]) {
      withSortKeys(encode(`\\indexentry{${piece.repeat(300_000)}}{1}`), "cs");
      withSortKeys(encode(`\\indexentry{a${piece}}{1}\n`.repeat(50_000)), "cs");
    }
    documentLocale("\\@writefile{toc}{\\select@language{".repeat(100_000));
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
