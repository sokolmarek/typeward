/// <reference types="node" />
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileQuery, findMatches, foldPage, matchRects, type TextRun } from "./page-text";
import { currentOutlineIndex, linkAt } from "./page-links";
import { createRenderEngine, type RenderEngine } from "./render-engine";

/** Objects 1..n of a PDF file, with the cross-reference table pdf.js expects. */
function pdfFile(objects: string[]): Uint8Array {
  let out = "%PDF-1.5\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;

/** Two pages. The first links to the second, to the web and to a local file. */
const FILE = pdfFile([
  `<< /Type /Catalog /Pages 2 0 R /Outlines 9 0 R /Names << /Dests 12 0 R >> >>`,
  `<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>`,
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 5 0 R
      /Resources << /Font << /F1 7 0 R >> >>
      /Annots [
        << /Type /Annot /Subtype /Link /Rect [100 700 160 712] /A << /S /GoTo /D (section.2) >> >>
        << /Type /Annot /Subtype /Link /Rect [100 650 300 690]
           /QuadPoints [200 690 300 690 200 678 300 678 100 662 150 662 100 650 150 650]
           /A << /S /URI /URI (https://doi.org/10.1000/182) >> >>
        << /Type /Annot /Subtype /Link /Rect [100 600 160 612] /A << /S /Launch /F (calc.exe) >> >>
        << /Type /Annot /Subtype /Link /Rect [100 550 160 562] /A << /S /GoTo /D (missing) >> >>
        << /Type /Annot /Subtype /Link /Rect [100 500 160 512] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>
      ] >>`,
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 6 0 R
      /Resources << /Font << /F1 7 0 R >> >> >>`,
  stream("BT /F1 12 Tf 100 700 Td (See Section 2) Tj ET"),
  stream("BT /F1 12 Tf 100 600 Td (Main result here) Tj 0 -14 Td (and its proof) Tj ET"),
  `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
  `null`,
  `<< /Type /Outlines /First 10 0 R /Last 11 0 R /Count 2 >>`,
  `<< /Title (Introduction) /Parent 9 0 R /Next 11 0 R /Dest [3 0 R /Fit] >>`,
  `<< /Title (Results) /Parent 9 0 R /Prev 10 0 R /Dest (section.2) /First 13 0 R /Last 13 0 R /Count 1 >>`,
  `<< /Names [(section.2) [4 0 R /XYZ 90 620 null]] >>`,
  `<< /Title (Nowhere) /Parent 11 0 R /Dest (missing) >>`,
]);

describe("a real PDF through pdf.js", () => {
  let engine: RenderEngine;
  beforeAll(async () => {
    const worker = createRequire(import.meta.url).resolve(
      "pdfjs-dist/legacy/build/pdf.worker.mjs",
    );
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
    engine = createRenderEngine({
      pdfjs,
      readFile: async () => FILE,
      scale: () => 1,
      dpr: () => 1,
      onPages: () => {},
      onDocument: () => {},
      onLoading: () => {},
      onError: (m) => {
        if (m) throw new Error(m);
      },
    });
    await engine.load("thesis.pdf");
  });
  afterAll(() => engine.dispose());

  it("offers the link into the document and the web link, and nothing else", async () => {
    const links = await engine.links(1);
    expect(links).toMatchObject([
      // Named "section.2" in the file, 620 pt up on an 800 pt page.
      { at: { page: 2, x: 90, y: 180 }, rects: [{ left: 100, top: 88, width: 60, height: 12 }] },
      { url: "https://doi.org/10.1000/182" },
    ]);
    // A link broken over two lines keeps one box per line.
    expect(links[1]!.rects).toEqual([
      { left: 200, top: 110, width: 100, height: 12 },
      { left: 100, top: 138, width: 50, height: 12 },
    ]);
    expect(linkAt(links, 120, 95)).toBe(links[0]);
    expect(linkAt(links, 120, 144)).toBe(links[1]);
    // Between the two lines of the web link there is no link.
    expect(linkAt(links, 120, 116)).toBeNull();
  });

  it("reads the outline with its levels and places", async () => {
    const outline = await engine.outline();
    expect(outline).toEqual([
      { title: "Introduction", level: 0, link: { at: { page: 1, x: 0, y: 0 } } },
      { title: "Results", level: 0, link: { at: { page: 2, x: 90, y: 180 } } },
      { title: "Nowhere", level: 1, link: null },
    ]);
    expect(currentOutlineIndex(outline, { page: 1, y: 300 })).toBe(0);
    expect(currentOutlineIndex(outline, { page: 2, y: 100 })).toBe(0);
    expect(currentOutlineIndex(outline, { page: 2, y: 200 })).toBe(1);
  });

  it("finds text on a page that was never rendered, where it is printed", async () => {
    const content = await engine.readText(2);
    const runs = content!.items.filter((it) => "str" in it) as TextRun[];
    const page = foldPage(runs);
    const matches = findMatches(page.text, compileQuery("result here and its", false)!);
    expect(matches).toHaveLength(1);
    const rects = matchRects(runs, page, matches[0]!, {
      styles: content!.styles as never,
      toPage: engine.toPage(2)!,
      measure: (t) => t.length,
    });
    expect(rects).toHaveLength(2);
    // Baselines at 600 and 586 on an 800 pt page.
    expect(rects[0]!.top).toBeLessThan(200);
    expect(rects[0]!.top + rects[0]!.height).toBeGreaterThan(200);
    expect(rects[1]!.top + rects[1]!.height).toBeGreaterThan(214);
    expect(rects[1]!.left).toBeCloseTo(100);
  });
});
