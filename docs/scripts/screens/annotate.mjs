// Produces the cropped/annotated variants of the raw captures:
//  - history-button.png : top-bar strip with the Project history button ringed
//  - build-pill.png     : the status bar with the engine name ringed
//  - pdf-pane.png       : the preview pane
//  - templates.png      : the template gallery
//
// Regions are derived from boxes.json (real element rects in CSS px, written by
// capture.mjs) rather than hard-coded, so a layout change moves the crop with
// the control instead of quietly cutting it in half. The PNGs are 2x.
//
// Run after capture.mjs: node scripts/screens/annotate.mjs
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT } from './tools.mjs';

const boxes = JSON.parse(readFileSync(join(OUT, 'boxes.json'), 'utf8'));

// Ring color: the app's own amber reads as chrome on Lamplight (the Recompile
// button is amber), so highlights use the docs' cooler signal color instead.
const RING = '#7fd7c8';
const SCALE = 2;

const meta = await sharp(join(OUT, 'editor.png')).metadata();
const W = meta.width / SCALE;
const H = meta.height / SCALE;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// region and highlight are CSS-px rects in page coordinates.
async function crop(src, dest, region, highlight) {
  const x = clamp(region.x, 0, W);
  const y = clamp(region.y, 0, H);
  const r = {
    left: Math.round(x * SCALE),
    top: Math.round(y * SCALE),
    width: Math.round(clamp(region.w, 1, W - x) * SCALE),
    height: Math.round(clamp(region.h, 1, H - y) * SCALE),
  };
  let img = sharp(join(OUT, src)).extract(r);
  if (highlight) {
    const pad = 3;
    const h = {
      x: (highlight.x - x - pad) * SCALE,
      y: (highlight.y - y - pad) * SCALE,
      w: (highlight.width + pad * 2) * SCALE,
      h: (highlight.height + pad * 2) * SCALE,
    };
    // Two strokes: a wide translucent halo under a crisp ring, so the mark
    // stays legible over both the dark chrome and the lit accent surfaces.
    const svg = `<svg width="${r.width}" height="${r.height}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="14"
        fill="none" stroke="${RING}" stroke-width="16" stroke-opacity="0.22"/>
      <rect x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" rx="14"
        fill="none" stroke="${RING}" stroke-width="5"/>
    </svg>`;
    img = img.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]);
  }
  await img.png().toFile(join(OUT, dest));
  console.log('wrote', dest);
}

const { saved, fileHistory, buildPill, editorPane, lastLine, previewPane, templateDialog } = boxes;

// Every crop starts and ends between two controls, so none is cut in half.
await crop('editor.png', 'history-button.png', { x: saved.x - 20, y: 0, w: W, h: 46 }, fileHistory);

await crop(
  'editor.png',
  'build-pill.png',
  {
    x: editorPane.x - 5,
    y: lastLine.y - 2,
    w: editorPane.width + 10,
    h: editorPane.y + editorPane.height + 6 - lastLine.y,
  },
  buildPill,
);

await crop('preview-full.png', 'pdf-pane.png', {
  x: previewPane.x - 4,
  y: previewPane.y - 4,
  w: previewPane.width + 8,
  h: previewPane.height + 8,
});

// Around the gallery alone, with enough margin to keep it floating.
await crop('templates-full.png', 'templates.png', {
  x: templateDialog.x - 26,
  y: templateDialog.y - 26,
  w: templateDialog.width + 52,
  h: templateDialog.height + 52,
});
