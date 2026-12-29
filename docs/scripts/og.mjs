// Builds public/og.png, the card link previews show.
//
// Run it after a brand change or a new picture of the app:  node scripts/og.mjs
//
// The ground and the type are one SVG rasterized by sharp (already a
// dependency, so this needs no extra tooling). The mark is not redrawn here: it
// is read from src/assets/brand/mark-on-dark.svg, the site's copy of the app's
// icon kit, so the card cannot drift from what the rest of the site shows.
// Re-copy that file from the kit before running this after a kit rebuild. It is
// the background-free build, because the card already has a ground of its own.
// The window is the picture of the start page. Type is set in Segoe UI and
// Georgia rather than in the fonts of the site because librsvg resolves fonts
// through the OS, not through node_modules, and these are the closest things
// installed.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const root = new URL('../', import.meta.url);
const markPath = new URL('src/assets/brand/mark-on-dark.svg', root);
const shotPath = new URL('src/assets/screens/app/hero-dark.png', root);
const outPath = new URL('public/og.png', root);

// Lamplight, matching src/styles/custom.css.
const BG = '#0d0c0a';
const INK = '#ede6d8';
const DIM = '#aaa59a';

const SANS = 'Segoe UI, Arial, sans-serif';
const SERIF = 'Georgia, Times New Roman, serif';

const LEFT = 72;
// The mark is cropped tight to the letterform (243 x 263, origin 134.5,124), so
// it is placed by its own box rather than by a padded square.
const MARK = { height: 50, y: 48 };
// Only the top of the window fits. It runs off the bottom of the card, which
// says "there is more" better than a small complete window would.
const SHOT = { width: 1200 - 2 * LEFT, y: 336, radius: 14 };

// Drop the mark's paths into a group rather than nesting an <svg>, which
// librsvg scales less predictably.
const markSource = await readFile(fileURLToPath(markPath), 'utf8');
const markBody = markSource.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const markScale = MARK.height / 263;
const markWidth = Math.round(243 * markScale);

const card = `<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="lamp" cx="1" cy="0" r="0.75">
      <stop offset="0" stop-color="#e8a34d" stop-opacity="0.2"/><stop offset="1" stop-color="#e8a34d" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="ember" cx="0" cy="0" r="0.6">
      <stop offset="0" stop-color="#c2691e" stop-opacity="0.22"/><stop offset="1" stop-color="#c2691e" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="${BG}"/>
  <rect width="1200" height="630" fill="url(#lamp)"/>
  <rect width="1200" height="630" fill="url(#ember)"/>
  <g transform="translate(${LEFT},${MARK.y}) scale(${markScale}) translate(-134.5,-124)">${markBody}</g>
  <text x="${LEFT + markWidth + 20}" y="87" font-family="${SANS}" font-size="38" font-weight="600" letter-spacing="-0.5" fill="${INK}">Typeward</text>
  <text x="${LEFT}" y="187" font-family="${SERIF}" font-size="60" letter-spacing="-1" fill="${INK}">Write LaTeX and Typst</text>
  <text x="${LEFT}" y="255" font-family="${SERIF}" font-size="60" letter-spacing="-1" fill="${INK}">on your own computer</text>
  <text x="${LEFT}" y="304" font-family="${SANS}" font-size="27" fill="${DIM}">A free editor for Windows, macOS, and Linux</text>
</svg>`;

const shotHeight = 630 - SHOT.y;
const rim = `M0,${shotHeight} V${SHOT.radius} a${SHOT.radius},${SHOT.radius} 0 0 1 ${SHOT.radius},-${SHOT.radius} H${SHOT.width - SHOT.radius} a${SHOT.radius},${SHOT.radius} 0 0 1 ${SHOT.radius},${SHOT.radius} V${shotHeight}`;
const overShot = (inner) =>
	Buffer.from(`<svg width="${SHOT.width}" height="${shotHeight}" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`);
const shot = await sharp(fileURLToPath(shotPath))
	.resize({ width: SHOT.width })
	.extract({ left: 0, top: 0, width: SHOT.width, height: shotHeight })
	.composite([
		{ input: overShot(`<path d="${rim}" fill="none" stroke="#fff" stroke-opacity="0.28" stroke-width="2"/>`) },
		{ input: overShot(`<path d="${rim} z" fill="#fff"/>`), blend: 'dest-in' },
	])
	.png()
	.toBuffer();

const png = await sharp(Buffer.from(card))
	.composite([{ input: shot, left: LEFT, top: SHOT.y }])
	.png({ compressionLevel: 9 })
	.toBuffer();
await writeFile(fileURLToPath(outPath), png);

// librsvg silently drops text when a font stack resolves to nothing, and an
// empty card would ship unnoticed. Every part must carry real detail.
const check = async (region, name) => {
	const stats = await sharp(png).extract(region).stats();
	const painted = stats.channels.some((c) => c.stdev > 10);
	console.log(`${name}: ${painted ? 'painted' : 'EMPTY'}`);
	return painted;
};

const painted = [
	await check({ left: LEFT, top: MARK.y, width: markWidth, height: MARK.height }, 'mark'),
	await check({ left: LEFT, top: 140, width: 600, height: 120 }, 'headline'),
	await check({ left: LEFT, top: SHOT.y, width: SHOT.width, height: shotHeight }, 'window'),
];
console.log(`${Math.round(png.length / 1024)} KB`);

if (painted.includes(false)) process.exitCode = 1;
