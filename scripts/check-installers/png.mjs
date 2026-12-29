// Reads just enough PNG to tell a window with something in it from an empty one.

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

const COLUMNS = 24;
const ROWS = 16;

/**
 * Looks at a grid of fields. In a field with text or an icon the brightness
 * jumps in many places; in an empty one, on a gradient, or at the edge of a
 * window it does not. A page of this app has something in many fields, an empty
 * window only in its title bar.
 */
export function describeShot(bytes) {
  const { width, height, step, sample, pixels } = decodePng(bytes);
  const light = (x, y) => {
    const at = (y * width + x) * step;
    if (step < 3 * sample) return pixels[at];
    return (pixels[at] * 3 + pixels[at + sample] * 6 + pixels[at + 2 * sample]) / 10;
  };
  let busy = 0;
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      const [x0, x1] = [Math.floor((column * width) / COLUMNS), Math.floor(((column + 1) * width) / COLUMNS)];
      const [y0, y1] = [Math.floor((row * height) / ROWS), Math.floor(((row + 1) * height) / ROWS)];
      let jumps = 0;
      const columns = new Set();
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0 + 1; x < x1; x++) {
          if (Math.abs(light(x, y) - light(x - 1, y)) <= 24) continue;
          jumps++;
          columns.add(x);
        }
      }
      if (jumps >= 12 && columns.size >= 6) busy++;
    }
  }
  const share = Math.round((busy * 100) / (COLUMNS * ROWS));
  return { blank: share < 5, share, detail: `${width}x${height}, something in ${share}% of the fields` };
}
