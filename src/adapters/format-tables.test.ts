import { describe, expect, it } from "vitest";
import { citationSnippet } from "./format-tables";

describe("citationSnippet", () => {
  it("cites any key in Typst, also one that ends a reference early", () => {
    expect(citationSnippet("typst", "smith:2020-a_b.c")).toBe("@smith:2020-a_b.c");
    expect(citationSnippet("typst", "müller2020")).toBe("@müller2020");
    expect(citationSnippet("typst", "https://doi.org/10.48550/arxiv.2403.04132")).toBe(
      '#cite(label("https://doi.org/10.48550/arxiv.2403.04132"))',
    );
    expect(citationSnippet("typst", "smith2020.")).toBe('#cite(label("smith2020."))');
    expect(citationSnippet("latex", "a/b")).toBe("\\cite{a/b}");
  });
});
