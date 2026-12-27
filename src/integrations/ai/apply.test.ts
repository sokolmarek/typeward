import { describe, expect, it } from "vitest";
import { bareReply, continueAfter, endOfLines, fitToSelection, mapRange } from "./apply";

const at = (doc: string, text: string) => ({
  from: doc.indexOf(text),
  to: doc.indexOf(text) + text.length,
});

describe("mapRange", () => {
  const doc = "First paragraph.\nThe passage.\nLast paragraph.\n";
  const range = at(doc, "The passage.");

  it("follows the passage when the file changed somewhere else", () => {
    for (const changed of [
      doc,
      doc.replace("First", "The very first"),
      doc.replace("First paragraph.\n", ""),
      doc.replace("Last", "The very last"),
      `${doc}More.\n`,
    ]) {
      const now = mapRange(doc, changed, range);
      expect(now && changed.slice(now.from, now.to)).toBe("The passage.");
    }
  });

  it("gives up when the passage itself changed", () => {
    expect(mapRange(doc, doc.replace("passage", "text"), range)).toBeNull();
    expect(mapRange(doc, "", range)).toBeNull();
    // Changes on both sides look like one change across the passage.
    expect(mapRange(doc, doc.replace("First", "1st").replace("Last", "3rd"), range)).toBeNull();
  });
});

describe("endOfLines", () => {
  it("never lands in the middle of a line", () => {
    const doc = "one two three\nfour\nfive";
    expect(endOfLines(doc, at(doc, "two"))).toBe(13);
    expect(endOfLines(doc, at(doc, "one two three\n"))).toBe(13);
    expect(endOfLines(doc, at(doc, "five"))).toBe(doc.length);
    expect(endOfLines(doc, { from: 14, to: 14 })).toBe(18);
  });
});

describe("what a model puts around its reply", () => {
  it("drops a code fence around the whole reply", () => {
    expect(bareReply("```latex\n\\section{A}\nText.\n```")).toBe("\\section{A}\nText.");
    expect(bareReply("\n~~~\nText.\n~~~\n")).toBe("Text.");
    expect(bareReply("```latex\n\\section{A}\nTe")).toBe("\\section{A}\nTe");
    expect(bareReply("<think>\nHmm.\n</think>\n\nText.").trim()).toBe("Text.");
  });

  it("leaves code that belongs to the text", () => {
    const twoBlocks = "```a\nx\n```\nand\n```b\ny\n```";
    expect(bareReply(twoBlocks)).toBe(twoBlocks);
    const intro = "Text:\n```\nx\n```";
    expect(bareReply(intro)).toBe(intro);
    const block = "```rust\nfn a() {}\n```";
    expect(fitToSelection("```rust\nfn b() {}\n```", block)).toBe("```rust\nfn b() {}\n```");
  });

  it("keeps the whitespace around the selection", () => {
    expect(fitToSelection("Better text.", "Some text.\n")).toBe("Better text.\n");
    expect(fitToSelection("Better text.\n\n", "  Some text.")).toBe("  Better text.");
    expect(fitToSelection("  \n", "Some text.\n")).toBe("");
  });
});

describe("continueAfter", () => {
  it("puts a space between two words and nowhere else", () => {
    expect(continueAfter("The results show", "that it works.")).toBe(" that it works.");
    expect(continueAfter("It works.", "Furthermore,")).toBe(" Furthermore,");
    expect(continueAfter("It works. ", "Furthermore,")).toBe("Furthermore,");
    expect(continueAfter("It works.\n", "Furthermore,")).toBe("Furthermore,");
    expect(continueAfter("It works", ", mostly.")).toBe(", mostly.");
    expect(continueAfter("\\cite{", "smith}")).toBe("smith}");
    expect(continueAfter("結果は", "良好である")).toBe("良好である");
    expect(continueAfter("", "Furthermore,")).toBe("Furthermore,");
  });

  it("does the same in front of what follows", () => {
    expect(continueAfter("One. ", "Two.", "Three.")).toBe("Two. ");
    expect(continueAfter("One", "two", "\\cite{a}")).toBe(" two ");
    for (const after of [" Three.", "\nThree.", ".", ", three", "}", "$", '"', "三"]) {
      expect(continueAfter("One. ", "Two", after)).toBe("Two");
    }
    expect(continueAfter("One. ", "Two.\n", "Three.")).toBe("Two.\n");
  });
});
