import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPdfSearch, type PdfSearch } from "./pdf-search";
import type { TextContent } from "./render-engine";

describe("PDF search", () => {
  let pages: string[];
  let reads: number[];
  let jumps: string[];
  let viewPage: number;
  let readDelay: (() => Promise<void>) | undefined;
  let search: PdfSearch;
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    reads = [];
    jumps = [];
    viewPage = 1;
    readDelay = undefined;
    createRoot((d) => {
      dispose = d;
      search = createPdfSearch({
        pageCount: () => pages.length,
        viewPage: () => viewPage,
        readText: async (p) => {
          reads.push(p);
          await readDelay?.();
          if (pages[p - 1] === "broken") throw new Error("bad page");
          return {
            items: [{ str: pages[p - 1], hasEOL: true }],
            styles: {},
            lang: null,
          } as unknown as TextContent;
        },
        onJump: (page, m) => jumps.push(`${page}:${m.start}`),
      });
    });
  });
  afterEach(() => {
    dispose();
    vi.useRealTimers();
  });

  const settle = () => vi.runAllTimersAsync();
  const status = () => `${search.position()} of ${search.count()}`;

  it("counts matches in the whole document and walks through them in a circle", async () => {
    pages = ["alpha beta", "nothing", "beta alpha alpha"];
    search.open();
    search.setQuery("alpha");
    await settle();
    expect(status()).toBe("1 of 3");
    expect(search.scanning()).toBe(false);
    search.step(1);
    expect(status()).toBe("2 of 3");
    search.step(1);
    search.step(1);
    expect(status()).toBe("1 of 3");
    search.step(-1);
    expect(status()).toBe("3 of 3");
    expect(jumps).toEqual(["1:0", "3:5", "3:11", "1:0", "3:11"]);
    expect(search.matchesOn(3)).toHaveLength(2);
    expect(search.matchesOn(2)).toHaveLength(0);
  });

  it("counts as searching from the first letter on, and not once emptied", async () => {
    pages = ["alpha"];
    search.open();
    await settle();
    expect(search.scanning()).toBe(false);
    search.setQuery("alp");
    expect(search.scanning()).toBe(true);
    await settle();
    expect(search.scanning()).toBe(false);
    search.setQuery("");
    await settle();
    expect(search.scanning()).toBe(false);
    expect(search.count()).toBe(0);
  });

  it("starts at the page the reader is on", async () => {
    pages = ["alpha", "alpha", "alpha"];
    viewPage = 2;
    search.open("alpha");
    await settle();
    expect(status()).toBe("2 of 3");
    expect(jumps).toEqual(["2:0"]);
  });

  it("stays at the match while the query is typed on, and reads the text once", async () => {
    pages = ["mode", "model", "modern model"];
    viewPage = 2;
    search.open();
    search.setQuery("mode");
    await settle();
    expect(status()).toBe("2 of 4");
    search.setQuery("moder");
    await settle();
    expect(status()).toBe("1 of 1");
    search.setQuery("modex");
    await settle();
    expect(status()).toBe("0 of 0");
    search.setQuery("model");
    await settle();
    expect(status()).toBe("2 of 2");
    expect(reads.sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("searches at once when Enter follows the typing", async () => {
    pages = ["one two two"];
    search.open();
    await settle();
    search.setQuery("two");
    search.step(1);
    await settle();
    expect(status()).toBe("1 of 2");
    expect(jumps).toEqual(["1:4"]);
  });

  it("honours the case switch", async () => {
    pages = ["Beta beta"];
    search.open("beta");
    await settle();
    expect(search.count()).toBe(2);
    search.setMatchCase(true);
    await settle();
    expect(search.count()).toBe(1);
    expect(search.matchesOn(1)).toEqual([{ start: 5, end: 9 }]);
  });

  it("searches the new text after a recompile without moving the reader", async () => {
    pages = ["alpha", "alpha alpha"];
    search.open("alpha");
    await settle();
    search.step(1);
    search.step(1);
    expect(status()).toBe("3 of 3");
    jumps = [];
    pages = ["alpha alpha", "a new alpha and alpha", "alpha"];
    search.documentChanged();
    // The old boxes would mark the wrong words on the new page.
    expect(search.matchesOn(2)).toHaveLength(0);
    search.documentChanged();
    await settle();
    expect(status()).toBe("4 of 5");
    expect(jumps).toEqual([]);
    search.step(1);
    expect(jumps).toEqual(["3:0"]);
  });

  it("waits for the pages still to be read before it steps on", async () => {
    pages = ["alpha", "alpha", "none", "alpha"];
    viewPage = 2;
    const waiting: (() => void)[] = [];
    readDelay = () => new Promise<void>((r) => waiting.push(r));
    const readNext = async () => {
      waiting.shift()!();
      await vi.advanceTimersByTimeAsync(0);
    };
    search.open("alpha");
    await vi.advanceTimersByTimeAsync(0);
    await readNext();
    expect(jumps).toEqual(["2:0"]);
    // Only page 2 is known so far, which does not make it the next page.
    search.step(1);
    expect(jumps).toEqual(["2:0"]);
    await readNext();
    expect(jumps).toEqual(["2:0"]);
    await readNext();
    expect(jumps).toEqual(["2:0", "4:0"]);
    // Backwards the page before is page 2, whatever is still missing after 4.
    search.step(-1);
    expect(jumps).toEqual(["2:0", "4:0", "2:0"]);
    search.step(-1);
    await readNext();
    expect(jumps).toEqual(["2:0", "4:0", "2:0", "1:0"]);
    await settle();
    expect(status()).toBe("1 of 3");
  });

  it("goes on past a page that cannot be read", async () => {
    pages = ["broken", "alpha"];
    search.open("alpha");
    await settle();
    expect(status()).toBe("1 of 1");
  });

  it("drops its results when closed and brings them back when opened again", async () => {
    pages = ["alpha"];
    search.open("alpha");
    await settle();
    search.close();
    expect(search.active()).toBe(false);
    expect(search.matchesOn(1)).toHaveLength(0);
    search.open();
    await settle();
    expect(status()).toBe("1 of 1");
    expect(reads).toEqual([1]);
  });
});
