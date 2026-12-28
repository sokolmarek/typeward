# PDF preview

Loads when you work under `src/components/pdf/`. `render-engine.ts` owns the document, the canvases and the text layers; `PdfViewer.tsx` is the interface around it.

- **pdf.js stays on the legacy build**, and at a version that still runs on Safari 16.4 (`package.json` pins it). The modern build uses the global `Iterator` when it loads. WKWebView before Safari 18.4 throws there, and no project opens any more. Do not simplify those imports.
- **`RenderingCancelledException` is normal**: a newer render took over. The engine counts generations and swallows it. Never show it as an error.
- **Links are found by position on the page, not as elements to click.** The text layer covers the page so that text can be selected, and a double-click has to stay the jump to the source, so a link waits until a second click is out of the question. The buttons in `PdfPageLayers.tsx` are for the keyboard and for screen readers only.
- **The dark reading filter sits on the canvas host of each page**, so what is painted above it (search results, comments) keeps its own colors.
- **`.pdf-text-layer` allows the selection on the layer itself**, not only on the text in it. Without that, WebKit refuses every selection, and with it PDF comments.
