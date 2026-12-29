// Makes the font metrics that TeX reads (TFM) from an AFM file and an encoding.
// TeX Live has none for the encodings of Cyrillic and Vietnamese in a small font.

/** The parts of an AFM file that TeX has a use for. */
export function readAfm(text) {
  const chars = new Map();
  const kerns = new Map();
  let angle = 0;
  let xHeight = 430;
  for (const line of text.split(/\r?\n/)) {
    const glyph =
      /^C -?\d+ ; WX (-?[\d.]+) ; N (\S+) ; B (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/.exec(line);
    if (glyph) {
      const [width, , bottom, right, top] = [1, 3, 4, 5, 6].map((i) => Number(glyph[i]));
      chars.set(glyph[2], {
        width,
        depth: Math.max(0, -bottom),
        height: Math.max(0, top),
        right,
      });
      continue;
    }
    const kern = /^KPX (\S+) (\S+) (-?[\d.]+)/.exec(line);
    if (kern) {
      if (!kerns.has(kern[1])) kerns.set(kern[1], []);
      kerns.get(kern[1]).push([kern[2], Number(kern[3])]);
      continue;
    }
    angle = Number(/^ItalicAngle (-?[\d.]+)/.exec(line)?.[1] ?? angle);
    xHeight = Number(/^XHeight (-?[\d.]+)/.exec(line)?.[1] ?? xHeight);
  }
  return { chars, kerns, angle, xHeight };
}

/** The glyph names of a dvips encoding file, by position. */
export function readEncoding(text) {
  const body = text.replace(/%.*$/gm, "");
  const names = body.slice(body.indexOf("["), body.lastIndexOf("]"));
  return [...names.matchAll(/\/([^\s/\]]+)/g)].map((m) => m[1]);
}

const LIGATURES = [
  ["hyphen", "hyphen", "endash"],
  ["endash", "hyphen", "emdash"],
  ["quoteleft", "quoteleft", "quotedblleft"],
  ["quoteright", "quoteright", "quotedblright"],
  ["comma", "comma", "quotedblbase"],
  ["less", "less", "guillemotleft"],
  ["greater", "greater", "guillemotright"],
  ["f", "f", "ff"],
  ["f", "i", "fi"],
  ["f", "l", "fl"],
  ["ff", "i", "ffi"],
  ["ff", "l", "ffl"],
];
/** The ones that would change the width of a word in a typewriter font. */
const NOT_IN_TYPEWRITER = new Set(["hyphen", "endash", "f", "ff"]);
/** What CM Unicode calls the same characters. */
const OTHER_NAMES = {
  emdash: ["emdash.cyr"],
  ff: ["f_f"],
  fi: ["f_i"],
  fl: ["f_l"],
  ffi: ["f_f_i"],
  ffl: ["f_f_l"],
};

/**
 * At most `limit` values, zero among them, that stand for all of `values` as
 * closely as they can. A TFM file has room for 15 heights and 15 depths.
 */
export function cluster(values, limit) {
  const sorted = [...new Set(values)].filter((v) => v !== 0).sort((a, b) => a - b);
  const groupsWithin = (tolerance) => {
    const groups = [];
    for (const value of sorted) {
      if (groups.length === 0 || value - groups.at(-1)[0] > tolerance) groups.push([]);
      groups.at(-1).push(value);
    }
    return groups;
  };
  let low = 0;
  let high = groupsWithin(0).length <= limit ? 0 : 5000;
  while (high - low > 0.5) {
    const middle = (low + high) / 2;
    if (groupsWithin(middle).length <= limit) high = middle;
    else low = middle;
  }
  const table = [0];
  const index = new Map([[0, 0]]);
  for (const group of groupsWithin(high)) {
    for (const value of group) index.set(value, table.length);
    table.push((group[0] + group.at(-1)) / 2);
  }
  return { table, index };
}

const HEADER_WORDS = 12;
/** Steps of a ligature program: a jump, the last step, and a kern. */
const JUMP = 129;
const LAST = 128;
const KERN = 128;

/** Ligatures and kerns of every character, as the four-byte steps of a TFM. */
function ligatureTable(afm, slots, mono) {
  const slotOf = (name) =>
    [name, ...(OTHER_NAMES[name] ?? [])].map((n) => slots.get(n)?.[0]).find((s) => s !== undefined);
  const programs = new Map();
  const add = (slot, step) => {
    if (!programs.has(slot)) programs.set(slot, []);
    programs.get(slot).push(step);
  };
  for (const [first, second, result] of LIGATURES) {
    if (mono && NOT_IN_TYPEWRITER.has(first)) continue;
    const [a, b, c] = [first, second, result].map(slotOf);
    if (a !== undefined && b !== undefined && c !== undefined) add(a, [b, 0, c]);
  }
  const kerns = new Map();
  for (const [name, pairs] of mono ? [] : afm.kerns) {
    for (const slot of slots.get(name) ?? []) {
      const taken = new Set((programs.get(slot) ?? []).map(([next]) => next));
      for (const [other, amount] of pairs) {
        for (const next of slots.get(other) ?? []) {
          if (!amount || taken.has(next)) continue;
          taken.add(next);
          if (!kerns.has(amount)) kerns.set(amount, kerns.size);
          const kern = kerns.get(amount);
          add(slot, [next, KERN + (kern >> 8), kern & 255]);
        }
      }
    }
  }
  // Every program starts behind a jump, because a character can only point at
  // the first 256 steps. Characters with the same program share it.
  const start = new Map();
  const jumps = [];
  const steps = [];
  const placed = new Map();
  for (const [slot, program] of programs) {
    const key = program.join(";");
    if (!placed.has(key)) {
      placed.set(key, programs.size + steps.length);
      program.forEach(([next, kind, value], i) =>
        steps.push([i === program.length - 1 ? LAST : 0, next, kind, value]),
      );
    }
    const at = placed.get(key);
    start.set(slot, jumps.length);
    jumps.push([JUMP, 0, at >> 8, at & 255]);
  }
  return { start, steps: [...jumps, ...steps], kerns: [...kerns.keys()] };
}

/** The TFM file for an AFM file in an encoding, both as read above. */
export function makeTfm(afm, encoding, { scheme, mono = false }) {
  const glyphs = encoding.map((name) => (name === ".notdef" ? undefined : afm.chars.get(name)));
  const slots = new Map();
  glyphs.forEach((glyph, slot) => {
    if (!glyph) return;
    if (!slots.has(encoding[slot])) slots.set(encoding[slot], []);
    slots.get(encoding[slot]).push(slot);
  });
  const present = glyphs.filter(Boolean);
  const first = glyphs.findIndex(Boolean);
  const last = glyphs.findLastIndex(Boolean);

  const italic = (glyph) =>
    afm.angle ? Math.max(0, Math.round(glyph.right - glyph.width)) : 0;
  const widths = cluster(present.map((g) => g.width), 254);
  const heights = cluster(present.map((g) => g.height), 15);
  const depths = cluster(present.map((g) => g.depth), 15);
  const italics = cluster(present.map(italic), 63);
  // The first width says that a character does not exist, so an accent without
  // a width needs a zero of its own.
  widths.index.set(0, widths.table.push(0) - 1);
  const ligatures = ligatureTable(afm, slots, mono);

  const fixed = (thousandths) => {
    const word = Buffer.alloc(4);
    word.writeInt32BE(Math.round((thousandths / 1000) * 2 ** 20));
    return word;
  };
  const space = afm.chars.get("space").width;
  const quad = afm.chars.get("emdash")?.width ?? 1000;
  const parameters = [
    Math.tan((-afm.angle * Math.PI) / 180) * 1000,
    space,
    mono ? 0 : space / 2,
    mono ? 0 : space / 3,
    afm.xHeight,
    mono ? 2 * space : quad,
    mono ? space : space / 3,
  ];
  const tables = [widths, heights, depths, italics].map((t) => t.table);
  const count = last - first + 1;
  const lengths = [
    HEADER_WORDS,
    first,
    last,
    ...tables.map((t) => t.length),
    ligatures.steps.length,
    ligatures.kerns.length,
    0,
    parameters.length,
  ];
  const total =
    6 +
    HEADER_WORDS +
    count +
    [...tables, ligatures.steps, ligatures.kerns, parameters].reduce((sum, t) => sum + t.length, 0);
  if (total > 32767) throw new Error("The font is too large for a TFM file");
  const sizes = Buffer.alloc(24);
  [total, ...lengths].forEach((value, i) => sizes.writeInt16BE(value, i * 2));

  // The checksum stays zero, which means that nothing is compared.
  const header = Buffer.alloc(HEADER_WORDS * 4);
  header.writeInt32BE(10 * 2 ** 20, 4);
  header[8] = scheme.length;
  header.write(scheme, 9, "latin1");

  const characters = Buffer.alloc(count * 4);
  glyphs.slice(first, last + 1).forEach((glyph, i) => {
    if (!glyph) return;
    const program = ligatures.start.get(first + i);
    characters[i * 4] = widths.index.get(glyph.width);
    characters[i * 4 + 1] = (heights.index.get(glyph.height) << 4) | depths.index.get(glyph.depth);
    characters[i * 4 + 2] =
      (italics.index.get(italic(glyph)) << 2) | (program === undefined ? 0 : 1);
    characters[i * 4 + 3] = program ?? 0;
  });
  return Buffer.concat([
    sizes,
    header,
    characters,
    ...tables.flat().map(fixed),
    Buffer.from(ligatures.steps.flat()),
    ...ligatures.kerns.map(fixed),
    ...parameters.map(fixed),
  ]);
}
