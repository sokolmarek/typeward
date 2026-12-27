/**
 * Glyph-level refinement of a thread highlight: matches an annotation's source
 * anchor text against the page's pdfjs text items and returns per-line word
 * rects in top-origin PDF points. Pure (no pdfjs import) so it unit-tests
 * without a worker. Reuses anchor.ts's masking/normalization/tokenizer so the
 * PDF-side matcher and the source-side matcher can never disagree on what a
 * word is. Below-threshold answers are null, never a guess — the caller falls
 * back to the SyncTeX box or the coarse band.
 */

import { maskMarkup, normalizeWord, wordRe } from "~/lib/pdf-annotations/anchor";

export interface PtRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Mirrors matchSelectionToSource's threshold — keep the two in lockstep. */
const MIN_SCORE = 0.6;

/** Vertical slop when testing item centers against the SyncTeX hbox. */
const BOX_SLOP_PT = 3;
/** Fallback window around the SyncTeX baseline: text sits mostly above `y`
 * (y is the baseline of the last line of the paragraph's first hbox), so the
 * window is asymmetric. */
const BAND_ABOVE_PT = 20;
const BAND_BELOW_PT = 8;
/** One-shot widened window for wrapped paragraphs SyncTeX attributed to a
 * neighboring line — bounded so a same-phrase match elsewhere on the page
 * can't be picked up. */
const WIDE_WINDOW_PT = 45;

/** Two typeset lines closer than this share a baseline group. */
const BASELINE_GROUP_PT = 2;

interface WordBox {
  norm: string;
  rect: PtRect;
  baseline: number;
}

function itemWords(
  items: Array<{ str: string; transform: number[]; width: number; height: number }>,
  pageHeightPt: number,
): WordBox[] {
  const out: WordBox[] = [];
  for (const item of items) {
    if (item.str.length === 0) continue;
    const left = item.transform[4];
    const baseline = pageHeightPt - item.transform[5];
    const top = baseline - item.height;
    // Per-word sub-rects prorated by char count — pdfjs reports one width per
    // item, not per glyph; close enough for a highlight band.
    const charW = item.width / item.str.length;
    const re = wordRe();
    let m: RegExpExecArray | null;
    while ((m = re.exec(item.str)) !== null) {
      const norm = normalizeWord(m[0]);
      if (!norm) continue;
      out.push({
        norm,
        rect: {
          left: left + m.index * charW,
          top,
          width: m[0].length * charW,
          height: item.height,
        },
        baseline,
      });
    }
  }
  // In the order of the file, which for TeX and Typst is reading order. Sorting
  // by position would weave the columns of a two-column page into each other.
  return out;
}

function mergePerBaseline(words: WordBox[]): PtRect[] {
  const rects: PtRect[] = [];
  let group: WordBox[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const left = Math.min(...group.map((w) => w.rect.left));
    const right = Math.max(...group.map((w) => w.rect.left + w.rect.width));
    const top = Math.min(...group.map((w) => w.rect.top));
    const bottom = Math.max(...group.map((w) => w.rect.top + w.rect.height));
    rects.push({ left, top, width: right - left, height: bottom - top });
    group = [];
  };
  for (const w of words) {
    if (group.length > 0 && Math.abs(w.baseline - group[0].baseline) >= BASELINE_GROUP_PT) {
      flush();
    }
    group.push(w);
  }
  flush();
  return rects;
}

/** Slide the anchor word sequence over the candidate stream — the same
 * ≥ MIN_SCORE match-ratio scoring as matchSelectionToSource, including its
 * single-word fallback when the window holds fewer words than the anchor. */
function matchWords(words: WordBox[], anchor: string[]): WordBox[] | null {
  const n = anchor.length;
  if (words.length < n) {
    const single = words.find((w) => w.norm === anchor[0]);
    return single ? [single] : null;
  }
  let bestScore = 0;
  let bestIdx = -1;
  for (let i = 0; i + n <= words.length; i++) {
    let matches = 0;
    for (let j = 0; j < n; j++) {
      if (words[i + j].norm === anchor[j]) matches++;
    }
    const score = matches / n;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestScore < MIN_SCORE) return null;
  return words.slice(bestIdx, bestIdx + n);
}

/**
 * @param items        pdfjs text items for the page (str + transform + extents)
 * @param pageHeightPt unscaled page height — pdfjs baselines are bottom-origin
 * @param ann          the annotation's SyncTeX geometry + source anchor text
 * @returns one merged rect per typeset line of the matched anchor, or null.
 */
export function locateAnchorRects(
  items: Array<{ str: string; transform: number[]; width: number; height: number }>,
  pageHeightPt: number,
  ann: { y: number; box?: PtRect | null; anchorText: string },
): PtRect[] | null {
  const anchorRe = wordRe();
  const masked = maskMarkup(ann.anchorText);
  const anchor: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(masked)) !== null) {
    const norm = normalizeWord(m[0]);
    if (norm) anchor.push(norm);
  }
  if (anchor.length === 0) return null;

  const words = itemWords(items, pageHeightPt);
  if (words.length === 0) return null;

  const box = ann.box ?? null;
  const narrow: [number, number] = box
    ? [box.top - BOX_SLOP_PT, box.top + box.height + BOX_SLOP_PT]
    : [ann.y - BAND_ABOVE_PT, ann.y + BAND_BELOW_PT];
  const center = box ? box.top + box.height / 2 : ann.y;
  const wide: [number, number] = [center - WIDE_WINDOW_PT, center + WIDE_WINDOW_PT];

  for (const [lo, hi] of [narrow, wide]) {
    const candidates = words.filter((w) => {
      const vc = w.rect.top + w.rect.height / 2;
      return vc >= lo && vc <= hi;
    });
    if (candidates.length === 0) continue;
    const matched = matchWords(candidates, anchor);
    if (matched) return mergePerBaseline(matched);
  }
  return null;
}

/** Text this far from the position still counts as being on its line. */
const LINE_REACH_PT = 8;
/** A wider gap than this many line heights separates two columns. */
const COLUMN_GAP = 2.5;

/**
 * The typeset line a bare position is on, for a thread whose words could not be
 * matched and that came without a box. `y` is a baseline. With `x` the answer
 * stays inside that column; without it the whole line counts.
 */
export function textLineRect(
  items: Array<{ str: string; transform: number[]; width: number; height: number }>,
  pageHeightPt: number,
  at: { x?: number; y: number },
): PtRect | null {
  const placed = items
    .filter((it) => it.str.trim() !== "" && it.width > 0)
    .map((it) => ({
      left: it.transform[4]!,
      right: it.transform[4]! + it.width,
      height: it.height,
      baseline: pageHeightPt - it.transform[5]!,
    }));
  // Nearest baseline; the column decides between two that are equally near.
  const distance = (it: (typeof placed)[number]) => {
    const { x } = at;
    const beside = x === undefined ? 0 : Math.max(it.left - x, x - it.right, 0);
    return Math.abs(it.baseline - at.y) + beside / 1000;
  };
  const nearest = placed.reduce<(typeof placed)[number] | null>(
    (best, it) => (best === null || distance(it) < distance(best) ? it : best),
    null,
  );
  if (!nearest || Math.abs(nearest.baseline - at.y) > LINE_REACH_PT) return null;

  const line = placed
    .filter((it) => Math.abs(it.baseline - nearest.baseline) < BASELINE_GROUP_PT)
    .sort((a, b) => a.left - b.left);
  let { left, right } = nearest;
  const gap = COLUMN_GAP * nearest.height;
  const joined = (it: (typeof placed)[number]) =>
    at.x === undefined || (it.left <= right + gap && it.right >= left - gap);
  // Outwards from the nearest piece, so a column gap on either side stops it.
  for (const it of line) if (it.left >= left && joined(it)) right = Math.max(right, it.right);
  for (const it of line.reverse()) if (it.left <= left && joined(it)) left = Math.min(left, it.left);
  const height = Math.max(...line.map((it) => it.height));
  return { left, top: nearest.baseline - height * 0.8, width: right - left, height };
}
