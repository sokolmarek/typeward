import { describe, expect, it } from "vitest";

import { buildImageWindow, imageSegments } from "./image";
import { parseVisualDoc, type VisualDoc } from "./parse";

function parse(text: string): VisualDoc {
  const doc = parseVisualDoc(text, { now: () => 0 });
  if (doc === null) throw new Error("unexpected abort");
  return doc;
}

describe("visible image", () => {
  it("reads styled text without its markup", () => {
    const text = "Plain \\textbf{bold} tail";
    const doc = parse(text);
    const win = buildImageWindow(doc, text, 0, text.length);
    expect(win.text).toBe("Plain  bold  tail");
  });

  it("maps image offsets back into the document", () => {
    const text = "A \\textbf{bc} d";
    const doc = parse(text);
    const win = buildImageWindow(doc, text, 0, text.length);
    const imgIdx = win.text.indexOf("bc");
    const docIdx = win.toDoc(imgIdx);
    expect(text.slice(docIdx, docIdx + 2)).toBe("bc");
    expect(win.fromDoc(docIdx)).toBe(imgIdx);
  });

  it("includes prose-wrapper arguments — searchable, not swallowed", () => {
    const text = "Claim\\footnote{hidden detail} and \\href{https://x}{link text}.";
    const doc = parse(text);
    const win = buildImageWindow(doc, text, 0, text.length);
    expect(win.text).toContain("hidden detail");
    expect(win.text).toContain("link text");
    expect(win.text).not.toContain("https");
    expect(win.text).not.toContain("footnote");
  });

  it("treats widgets as single space-class units", () => {
    const text = "see \\cite{knuth} now";
    const doc = parse(text);
    const segs = imageSegments(doc, 0, text.length);
    const spaceSegs = segs.filter((s) => s.kind === "space");
    expect(spaceSegs).toHaveLength(1);
    const win = buildImageWindow(doc, text, 0, text.length);
    expect(win.text).toBe("see   now");
  });
});
