// Reads just enough PNG to tell whether a window shows what it should.

import { inflateSync } from "node:zlib";

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Width, height and the bytes of the pixels. Palettes and interlacing are not read. */
export function decodePng(bytes) {
  if (bytes.length < 33 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let at = 8;
  let header;
  const data = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        channels: CHANNELS[body[9]],
        interlaced: body[12] !== 0,
      };
    } else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    at += length + 12;
  }
  const { width, height, depth, channels, interlaced } = header ?? {};
  if (!channels || interlaced || (depth !== 8 && depth !== 16)) throw new Error("a kind of PNG that is not read here");
  const step = channels * (depth / 8);
  const stride = width * step;
  const raw = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const left = x >= step ? pixels[y * stride + x - step] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const corner = y && x >= step ? pixels[(y - 1) * stride + x - step] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + guess) & 255;
    }
  }
  return { width, height, step, sample: depth / 8, pixels };
}

/** A picture to ask for its pixels. */
function open(bytes) {
  const { width, height, step, sample, pixels } = decodePng(bytes);
  const colorAt = (x, y) => {
    const at = (y * width + x) * step;
    // Gray has one value for all three.
    return step < 3 * sample ? [pixels[at], pixels[at], pixels[at]] : [pixels[at], pixels[at + sample], pixels[at + 2 * sample]];
  };
  const light = (x, y) => {
    const [r, g, b] = colorAt(x, y);
    return (r * 3 + g * 6 + b) / 10;
  };
  /** The part of an area that lies in the picture: a long document reaches below its window. */
  const cut = ({ x, y, w, h }) => {
    const [x0, y0] = [Math.max(0, Math.round(x)), Math.max(0, Math.round(y))];
    const [x1, y1] = [Math.min(width, Math.round(x + w)), Math.min(height, Math.round(y + h))];
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  };
  return { width, height, colorAt, light, cut };
}

/**
 * Counts the fields of a grid with something in them. In a field with text or an
 * icon the brightness jumps in many places; in an empty one, on a gradient, or
 * at the edge of a window it does not.
 */
function busyFields({ light }, area, columns, rows) {
  let busy = 0;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const [x0, x1] = [column, column + 1].map((n) => area.x + Math.floor((n * area.w) / columns));
      const [y0, y1] = [row, row + 1].map((n) => area.y + Math.floor((n * area.h) / rows));
      let jumps = 0;
      const places = new Set();
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0 + 1; x < x1; x++) {
          if (Math.abs(light(x, y) - light(x - 1, y)) <= 24) continue;
          jumps++;
          places.add(x);
        }
      }
      if (jumps >= 12 && places.size >= 6) busy++;
    }
  }
  return busy;
}

/** Less than one short line of text has at the smallest zoom. */
export const INK_OF_A_LINE = 60;

/** The dark pixels between white ones, or null when there is no white page. */
function inkOnPaper({ colorAt, light }, area) {
  let paper = 0;
  let ink = 0;
  for (let y = area.y; y < area.y + area.h; y++) {
    const white = [];
    for (let x = area.x; x < area.x + area.w; x++) if (colorAt(x, y).every((v) => v >= 254)) white.push(x);
    const [first, last] = [white[0], white.at(-1)];
    // White letters are no page.
    if (!white.length || last - first < area.w / 4 || white.length < (last - first) / 2) continue;
    paper += white.length;
    for (let x = first; x <= last; x++) if (light(x, y) < 200) ink++;
  }
  return paper > (area.w * area.h) / 10 ? ink : null;
}

/** What is wrong with one area of a picture, or "". */
function areaTrouble(picture, name, box) {
  if (!box) return `there is no ${name}`;
  const area = picture.cut(box);
  const [columns, rows] = [area.w, area.h].map((size) => Math.round(size / 42));
  if (columns < 3 || rows < 3) return `the ${name} has only ${area.w}x${area.h} pixels`;
  if (name !== "page") return busyFields(picture, area, columns, rows) < 3 ? `the ${name} is empty` : "";
  const ink = inkOnPaper(picture, area);
  if (ink === null) return "the preview shows no page";
  return ink < INK_OF_A_LINE ? `the page in the preview is empty, with ${ink} dark pixels` : "";
}

/**
 * Whether a window shows what it should. A page of this app has something in
 * many fields, an empty window only in its title bar. The sidebar alone is
 * enough for that, so each of the `areas` has to show something by itself, and
 * the one named `page` a page of a PDF with text on it.
 */
export function describeShot(bytes, areas = {}) {
  const picture = open(bytes);
  const { width, height } = picture;
  const [columns, rows] = [24, 16];
  const busy = busyFields(picture, { x: 0, y: 0, w: width, h: height }, columns, rows);
  const share = Math.round((busy * 100) / (columns * rows));
  const troubles = Object.entries(areas).map(([name, box]) => areaTrouble(picture, name, box)).filter(Boolean);
  const detail = [`${width}x${height}, something in ${share}% of the fields`, ...troubles].join("; ");
  return { ok: share >= 5 && !troubles.length, detail };
}

/** Luminance as WCAG defines it, from 0 to 1. */
function luminance(color) {
  const [r, g, b] = color.map((v) => (v <= 10 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Whether the title of a window can be read. `bar` is the title bar right of the
 * three buttons. macOS 26 picks the color of the title and that of the bar apart
 * from each other, and they can be the same.
 */
export function readTitle(bytes, bar) {
  const { colorAt, cut } = open(bytes);
  const { x, y, w, h } = cut(bar);
  const counts = new Map();
  for (let row = y; row < y + h; row++) {
    for (let column = x; column < x + w; column++) {
      const color = colorAt(column, row).join();
      counts.set(color, (counts.get(color) ?? 0) + 1);
    }
  }
  const colors = [...counts].sort((a, b) => b[1] - a[1]).map(([color, count]) => [luminance(color.split(",").map(Number)), count]);
  const [behind] = colors[0] ?? [];
  // 3 to 1 is the least that WCAG asks for large text.
  const contrast = (front) => (Math.max(front, behind) + 0.05) / (Math.min(front, behind) + 0.05);
  const strong = colors.reduce((sum, [front, count]) => sum + (contrast(front) >= 3 ? count : 0), 0);
  // The word Typeward alone has more than 200.
  return { readable: strong >= 100, detail: `${strong} pixels of ${w}x${h} stand out from the bar` };
}
