// Captures the screenshots and clips of the docs by driving the real frontend
// (the vite dev server) in a headless browser with the IPC mock from ./mock.js.
//
// Run: node scripts/screens/capture.mjs [shots|videos] [clip name]
// See README.md for what it needs. Output: out/*.png, *.webm, boxes.json.
// Look at every file before you copy the keepers.
import { readFileSync, mkdirSync, writeFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installMock } from './mock.js';
import { installOverlay } from './overlay.js';
import { EARLIER, EDIT, MAIN_TEX, NOW, REFS_BIB } from './sample.mjs';
import { APP, HERE, OUT, launch } from './tools.mjs';

mkdirSync(OUT, { recursive: true });

// 1440x900 at 2x for stills and clips alike, so the app never changes scale
// between them. Narrower boxes crop the PDF pane: at 1280 the preview clips the
// page's left margin and the zoom control falls off the right edge.
const VIEWPORT = { width: 1440, height: 900 };
// Locale and time zone are pinned: without them the app formats every history
// timestamp and date placeholder in the capture machine's locale, and the docs
// end up shipping Czech dates to an English page.
const SHELL = {
  viewport: VIEWPORT,
  colorScheme: 'dark',
  locale: 'en-US',
  timezoneId: 'Europe/London',
};
const ROOT = 'C:\\Users\\you\\Documents\\Typeward\\my-first-article';
const THESIS = 'C:\\Users\\you\\Documents\\Typeward\\phd-thesis';
const SLIDES = 'C:\\Users\\you\\Documents\\Typeward\\group-meeting-slides';
const NOTEBOOK = 'C:\\Users\\you\\Documents\\Typeward\\lab-notebook';
const GUARD = 'C:\\Users\\you\\AppData\\Roaming\\com.typeward.app\\latexmk-shell-guard.pl';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const COMPILE_MS = 840;

const pdf = (name) => readFileSync(join(HERE, name)).toString('base64');
const version = (digit, ago, relPath, text) => ({
  hash: digit.repeat(64),
  ts: NOW - ago,
  size: Buffer.byteLength(text),
  relPath,
  text,
});
// The manifests that ship with the app, in the order of the names, as Rust
// lists them.
const TEMPLATES = join(HERE, '..', '..', '..', 'src-tauri', 'resources', 'templates');
const templates = ['latex', 'typst']
  .flatMap((format) => readdirSync(join(TEMPLATES, format)).map((name) => join(TEMPLATES, format, name)))
  .map((dir) => JSON.parse(readFileSync(join(dir, 'template.json'), 'utf8')))
  .map((t) => ({ thumbnail: null, variables: [], files: [], ...t, id: `builtin:${t.id}`, source: 'builtin' }))
  .sort((a, b) => a.name.localeCompare(b.name));

export const data = {
  now: NOW,
  pdf: pdf('sample.pdf'),
  editedPdf: pdf('sample-edited.pdf'),
  editedMark: EDIT.typed,
  compileMs: COMPILE_MS,
  // The defaults of a new installation (Settings::default in settings.rs),
  // except for the theme, the finished first run and one space.
  settings: {
    theme: 'lamplight',
    accent: 'violet-cyan',
    editor: {
      autoCompile: false, keybindings: 'none', lineWrap: true, fontSize: 13,
      stopOnFirstError: true, lineNumbers: true, highlightActiveLine: true,
      autocomplete: true, bracketMatching: true, mathPreview: true, autoCloseBrackets: true,
      tabSize: 2, lineHeight: 'normal', autosaveEnabled: true, autosaveDelayMs: 500,
      pdfDefaultZoom: 'fit-width', pdfInvertDark: false, visualModeLatex: false,
    },
    projectsRoot: 'C:\\Users\\you\\Documents\\Typeward',
    compileEngine: 'system-tex',
    typstEngine: 'auto',
    onboarded: true,
    ui: {
      density: 'cozy', uiScale: 100, animations: true, ambientLights: true,
      accentGradient: true, glowEffects: true, customThemesEnabled: false, activeCustomTheme: null,
    },
    workspace: {
      enableSpaces: true, enableTags: true, notificationsPanelDefault: false,
      defaultView: 'cards', defaultSort: 'last-opened', widgets: {},
      dashboardEnabled: false, dashboardOrder: [], projectCardWords: false,
      statsCards: [], spaces: [{ id: 'research', name: 'Research', tint: 'accent' }],
      editorLayout: 'split', consolePosition: 'pdf-tab', sidebarPx: null, centerSplit: 0.55,
      showHiddenFiles: false,
    },
    integrations: {
      references: { betterBibTex: { enabled: false }, zoteroWeb: {}, mendeley: {} },
      cloud: { accounts: [] },
      ai: { enabled: false, perProviderModel: {} },
      grammar: { enabled: false },
      templates: { recentTemplateIds: [] },
    },
    profile: { displayName: '', email: '', affiliation: '' },
    updates: { checkAutomatically: false },
    history: { maxVersionsPerFile: 50 },
    shortcuts: {},
  },
  projects: [
    {
      rootPath: ROOT, rootFile: 'main.tex', format: 'latex', name: 'My first article',
      lastOpenedAt: NOW - 2 * HOUR, createdAt: NOW - 3 * HOUR, modifiedAt: NOW - 2 * HOUR,
    },
    {
      rootPath: THESIS, rootFile: 'main.tex', format: 'latex', name: 'PhD thesis',
      tags: ['research', 'draft'], space: 'research', deadline: '2027-02-12',
      lastOpenedAt: NOW - 2 * DAY, createdAt: NOW - 60 * DAY, modifiedAt: NOW - 2 * DAY,
    },
    {
      rootPath: SLIDES, rootFile: 'main.tex', format: 'latex', name: 'Group meeting slides',
      tags: ['slides'], lastOpenedAt: NOW - 5 * DAY, createdAt: NOW - 20 * DAY, modifiedAt: NOW - 5 * DAY,
    },
    {
      rootPath: NOTEBOOK, rootFile: 'main.typ', format: 'typst', name: 'Lab notebook',
      tags: ['research'], space: 'research',
      lastOpenedAt: NOW - 6 * DAY, createdAt: NOW - 90 * DAY, modifiedAt: NOW - 6 * DAY,
    },
  ],
  files: {
    [ROOT + '::main.tex']: MAIN_TEX,
    [ROOT + '::refs.bib']: REFS_BIB,
  },
  dirs: {
    [ROOT]: [
      { name: 'figures', isDirectory: true, isFile: false, isSymlink: false },
      { name: 'main.tex', isDirectory: false, isFile: true, isSymlink: false },
      { name: 'refs.bib', isDirectory: false, isFile: true, isSymlink: false },
    ],
    [ROOT + '\\figures']: [],
  },
  templates,
  citations: [{ key: 'knuth1984', file: 'refs.bib', line: 1, context: 'Literate Programming' }],
  history: [
    version('a', 2 * HOUR, 'main.tex', EARLIER[0]),
    version('b', 3 * HOUR, 'main.tex', EARLIER[1]),
    version('c', 22 * HOUR, 'main.tex', EARLIER[2]),
    version('d', 22.4 * HOUR, 'refs.bib', REFS_BIB),
    version('e', 23 * HOUR, 'main.tex', EARLIER[3]),
  ],
  // What latexmk of TeX Live prints for this document, shortened. The first line
  // is the one that Typeward adds (run_system_tex and rc_args in src-tauri/src),
  // so keep its arguments and their order in step.
  compileLog: [
    `$ latexmk -norc -r ${GUARD} -pdf -synctex=1 -interaction=nonstopmode -halt-on-error main.tex`,
    'Rc files read (in order):',
    `  ${GUARD}`,
    'Latexmk: This is Latexmk, John Collins, 9 March 2026. Version 4.88.',
    "Latexmk: applying rule 'pdflatex'...",
    '------------',
    "Run number 1 of rule 'pdflatex'",
    '------------',
    '------------',
    `Running 'pdflatex  -synctex=1 -interaction=nonstopmode -halt-on-error -recorder  "main.tex"'`,
    '------------',
    'This is pdfTeX, Version 3.141592653-2.6-1.40.29 (TeX Live 2026/W32TeX) (preloaded format=pdflatex)',
    ' restricted \\write18 enabled.',
    'entering extended mode',
    '(./main.tex',
    'LaTeX2e <2026-06-01>',
    'Document Class: article 2025/01/22 v1.4n Standard LaTeX document class',
    ...['base/size11.clo', 'base/inputenc.sty', 'base/fontenc.sty', 'amsmath/amsmath.sty', 'amsfonts/amssymb.sty',
      'graphics/graphicx.sty', 'hyperref/hyperref.sty'].map((f) => `(c:/texlive/2026/texmf-dist/tex/latex/${f})`),
    '(./main.aux) (./main.out) [1] (./main.aux) )',
    `Output written on main.pdf (1 page, ${statSync(join(HERE, 'sample.pdf')).size} bytes).`,
    'SyncTeX written on main.synctex.gz.',
    'Transcript written on main.log.',
    "Latexmk: Log file says output to 'main.pdf'",
    'Latexmk: All targets (main.pdf) are up-to-date',
    '',
  ].join('\n'),
  engineProbe: {
    engines: [
      ['pdflatex', 'pdfTeX 3.141592653-2.6-1.40.29 (TeX Live 2026)'],
      ['xelatex', 'XeTeX 3.141592653-2.6-0.999998 (TeX Live 2026)'],
      ['lualatex', 'LuaHBTeX, Version 1.24.0 (TeX Live 2026)'],
      ['latexmk', 'Latexmk, John Collins, 9 March 2026. Version 4.88'],
      ['tectonic', 'Tectonic 0.15.0'],
      ['typst', null],
      ['pandoc', null],
    ].map(([name, version]) => ({
      name,
      path: version && `C:\\texlive\\2026\\bin\\windows\\${name}.exe`,
      version,
      installed: version !== null,
    })),
    anyLatexAvailable: true,
    tectonicBundled: true,
  },
};

// Chromium reserves some Ctrl chords (Ctrl+N for sure) even under Playwright,
// so app-level shortcuts are dispatched as synthetic keydown events instead --
// the app's command router listens on the page and takes them fine.
function chord(page, key, { ctrl = true, shift = false } = {}) {
  return page.evaluate(
    ([key, ctrl, shift]) => {
      const target = document.activeElement ?? document.body;
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key, ctrlKey: ctrl, shiftKey: shift, bubbles: true, cancelable: true })
      );
    },
    [key, ctrl, shift]
  );
}

const errors = [];
function watch(page, label) {
  page.on('console', (m) => { if (m.type() === 'error' || m.text().startsWith('[mock]')) errors.push(`[${label}] ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push(`[${label}] ${String(e).slice(0, 200)}`));
}

async function openLibrary(page) {
  await page.goto(APP, { waitUntil: 'networkidle' });
  await page.waitForSelector('h1:has-text("Library")');
}

async function openEditorViaLibrary(page) {
  await openLibrary(page);
  await page.locator('div[role="button"].card-glow', { hasText: 'My first article' }).first().click();
  await page.waitForSelector('.cm-content');
  await page.waitForTimeout(600);
}

// Leaves the cursor in a line of text: on a line with braces it would light up
// the pair.
async function compileSample(page) {
  await page.locator('.cm-line', { hasText: 'Typesetting is a solved problem' }).click();
  await page.keyboard.press('End');
  await chord(page, 'Enter');
  await page.waitForSelector('[data-page="1"] canvas');
}

// The pointer waits in a corner, so no tooltip and no hover color gets into a
// still.
async function shoot(page, name, settle = 500) {
  await page.mouse.move(VIEWPORT.width - 1, VIEWPORT.height - 1);
  await page.waitForTimeout(settle);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

async function shotPage(browser, seed, label) {
  const ctx = await browser.newContext({ ...SHELL, deviceScaleFactor: 2 });
  await ctx.addInitScript(installMock, seed);
  const page = await ctx.newPage();
  watch(page, label);
  return page;
}

async function screenshots() {
  const browser = await launch();

  // The first-run screen shows only on a new installation without projects.
  const fresh = await shotPage(
    browser,
    { ...data, settings: { ...data.settings, onboarded: false }, projects: [] },
    'welcome',
  );
  await fresh.goto(APP, { waitUntil: 'networkidle' });
  await fresh.waitForSelector('text=Ready to compile LaTeX and Typst');
  await shoot(fresh, 'welcome', 1200);
  await fresh.context().close();

  const page = await shotPage(browser, data, 'shots');

  await openLibrary(page);
  await shoot(page, 'library', 800);

  // Element rects used by annotate.mjs. Collected as each state is reached,
  // because a dialog's box cannot be measured after the dialog is gone.
  const boxes = {};

  await page.locator('.card-glow', { hasText: 'New project' }).first().click();
  await page.waitForSelector('text=Pick a format');
  await shoot(page, 'new-project');
  await page.locator('[role="dialog"]').getByRole('button', { name: 'Template', exact: true }).click();
  await page.waitForSelector('text=Pick a template');
  await page.waitForSelector('text=IEEE conference paper');
  await page.waitForTimeout(400);
  boxes.templateDialog = await page.locator('[role="dialog"]').last().boundingBox();
  // The gallery opens on top of the New project dialog. Hide that one for the
  // frame, or its buttons show around the edges of the crop.
  await page.evaluate(() => {
    const dialogs = document.querySelectorAll('[role="dialog"]');
    if (dialogs.length > 1) dialogs[0].style.visibility = 'hidden';
  });
  await shoot(page, 'templates-full');

  // Before the first compile: the popover is translucent, and over a white page
  // the text of that page shows through the list.
  await openEditorViaLibrary(page);
  await page.locator('button[aria-label="Project history"]').click();
  await page.waitForSelector('[role="group"][aria-label="Project history"]');
  await shoot(page, 'history');
  await page.keyboard.press('Escape');

  await compileSample(page);
  await shoot(page, 'editor', 900);
  for (const [key, sel] of Object.entries({
    saved: 'text=/^Saved$/',
    fileHistory: 'button[aria-label="Project history"]',
    buildPill: 'button:has-text("pdfLaTeX")',
    editorPane: '[data-pane="editor"]',
    lastLine: '.cm-line:has-text("set from a single line")',
  })) {
    boxes[key] = await page.locator(sel).first().boundingBox();
  }

  // The Logs toggle of the preview toolbar is in its More menu at this width.
  await page.locator('button[aria-label*="Show the build log"]').click();
  await page.waitForSelector('text=Latexmk: All targets');
  await shoot(page, 'logs');
  await page.locator('button[aria-label="Logs"]').filter({ visible: true }).click();

  await chord(page, 'k');
  await page.waitForSelector('div[role="dialog"][aria-label="Command palette"]');
  await page.keyboard.type('insert');
  await shoot(page, 'palette');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.waitForSelector('text=Density & motion');
  await shoot(page, 'settings-appearance');
  await page.locator('nav[aria-label="Settings"]').getByRole('button', { name: 'Editor', exact: true }).click();
  await page.waitForSelector('text=How the source pane works');
  await shoot(page, 'settings-editor');

  // The preview pane with room for its whole toolbar. At the default split half
  // of the controls are in the More menu.
  const { settings } = data;
  const wide = await shotPage(
    browser,
    { ...data, settings: { ...settings, workspace: { ...settings.workspace, centerSplit: 0.3 } } },
    'preview',
  );
  await openEditorViaLibrary(wide);
  await compileSample(wide);
  await shoot(wide, 'preview-full', 900);
  boxes.previewPane = await wide.locator('[data-pane="preview"]').boundingBox();

  writeFileSync(join(OUT, 'boxes.json'), JSON.stringify(boxes, null, 2));
  await browser.close();
}

// ---- clips ---------------------------------------------------------------
//
// Every clip is driven through the overlay (./overlay.js): the pointer travels
// to a control before the real click fires, shortcuts show their keycaps, and
// each step names itself in a caption, so a viewer can follow what happened
// without reading the surrounding page.
//
// The driver also drops marks. Recording starts when the page is created, so
// the app's load and the walk to the starting state are unavoidably in the
// file; mark('start') and mark('end') tell postprocess.mjs where the clip
// really begins and ends, and everything outside is trimmed away. That is what
// keeps the loop tight instead of parking on a dead frame.

const clipSay = (page, text, settle) => page.evaluate(([t, s]) => window.__demo.say(t, s), [text, settle]);
const clipKeys = (page, list, hold) => page.evaluate(([l, h]) => window.__demo.keys(l, h), [list, hold]);
const cursorAt = (page, x, y) => page.evaluate(([x, y]) => window.__demo.at(x, y), [x, y]);
const cursorFade = (page) => page.evaluate(() => window.__demo.fade());

function asLocator(page, target) {
  return typeof target === 'string' ? page.locator(target).first() : target;
}

// Glide the pointer onto a control, ripple, then let Playwright do the real
// click underneath.
async function clipClick(page, target, opts = {}) {
  const loc = asLocator(page, target);
  // Scroll first, then measure: a box read before the scroll would park the
  // pointer at pre-scroll coordinates, which is how it ends up off-frame while
  // Playwright clicks something the viewer never sees it reach.
  await loc.scrollIntoViewIfNeeded();
  await page.waitForTimeout(220);
  const box = await loc.boundingBox();
  if (!box) throw new Error(`clipClick: target not visible (${String(target)})`);
  const x = box.x + (opts.fx ?? 0.5) * box.width;
  const y = box.y + (opts.fy ?? 0.5) * box.height;
  await page.evaluate(([x, y]) => window.__demo.to(x, y), [x, y]);
  await page.evaluate(() => window.__demo.tap());
  await loc.click();
  await page.waitForTimeout(opts.after ?? 320);
}

async function scrollSource(page, top) {
  await page.locator('.cm-scroller').first().evaluate((el, y) => el.scrollTo({ top: y, behavior: 'smooth' }), top);
  await page.waitForTimeout(700);
}

// Keycaps and the shortcut itself, fired on the beat the caps light up.
async function clipChord(page, caps, key, mods = {}) {
  const shown = clipKeys(page, caps);
  await page.waitForTimeout(430);
  await chord(page, key, mods);
  await shown;
}

// `node capture.mjs videos focus-mode` re-records one clip instead of all four.
const ONLY_CLIP = process.argv[3];

// Clips run on the app's slowest autosave preset. On the 500ms default the
// buffer saves itself while the pointer is still travelling, so the top bar has
// already flipped to "Saved" before the Ctrl+S keycaps land and the clip
// appears to claim credit for a save that already happened.
const clipData = {
  ...data,
  settings: { ...data.settings, editor: { ...data.settings.editor, autosaveDelayMs: 2000 } },
};

async function video(name, drive) {
  if (ONLY_CLIP && name !== ONLY_CLIP) return;
  // The screencast samples the compositor, not the page, so a context-level
  // deviceScaleFactor buys nothing: the frames arrive at 1x and Playwright just
  // letterboxes them into the requested size. Forcing the scale factor on the
  // browser itself is what actually produces a 2x tape. The context still needs
  // it: the preview reads devicePixelRatio to pick the size of its canvases.
  const browser = await launch(['--force-device-scale-factor=2']);
  const ctx = await browser.newContext({
    ...SHELL,
    deviceScaleFactor: 2,
    recordVideo: { dir: OUT, size: { width: VIEWPORT.width * 2, height: VIEWPORT.height * 2 } },
  });
  await ctx.addInitScript(installMock, clipData);
  await ctx.addInitScript(installOverlay, { accent: '#e8a34d' });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const marks = {};
  const mark = (label) => {
    marks[label] = Number(((Date.now() - t0) / 1000).toFixed(2));
  };
  watch(page, name);
  await drive(page, mark);
  mark('end');
  await ctx.close();
  await browser.close();
  // Playwright names videos with a random hash; rename the newest.
  const vids = readdirSync(OUT).filter((f) => f.endsWith('.webm') && !f.startsWith('doc-'));
  if (vids.length) renameSync(join(OUT, vids[0]), join(OUT, `doc-${name}.webm`));
  writeFileSync(join(OUT, `doc-${name}.marks.json`), JSON.stringify(marks, null, 2));
  console.log(`clip ${name}:`, marks);
}

// One throwaway load so vite has transformed every module before the recorded
// context starts; a cold first paint would otherwise eat seconds of tape.
async function warm() {
  const browser = await launch();
  const ctx = await browser.newContext({ ...SHELL });
  await ctx.addInitScript(installMock, data);
  const page = await ctx.newPage();
  await page.goto(APP, { waitUntil: 'networkidle' });
  await page.waitForSelector('h1:has-text("Library")');
  await ctx.close();
  await browser.close();
}

async function videos() {
  await warm();

  // Compiling: edit, save, watch the preview catch up. The click into the
  // source is not decoration -- core.save is editor-scoped, so the shortcut
  // only fires once CodeMirror actually holds focus.
  await video('compile-flow', async (page, mark) => {
    await openEditorViaLibrary(page);
    await cursorAt(page, 520, 300);
    mark('start');
    await clipSay(page, 'Write in the source pane', 400);
    // The mock answers with sample-edited.pdf, which has this sentence in it.
    await clipClick(page, page.locator('.cm-line', { hasText: EDIT.after }).first(), { fx: 0.12 });
    await page.keyboard.press('End');
    await page.keyboard.type(EDIT.typed, { delay: 55 });
    await page.waitForTimeout(500);
    await clipSay(page, 'Ctrl+S saves the file and compiles it', 350);
    await clipChord(page, ['Ctrl', 'S'], 's');
    await page.waitForSelector('[data-page="1"] canvas', { timeout: 15000 });
    await clipSay(page, 'The preview swaps in the new PDF', 600);
    mark('poster');
    await page.waitForTimeout(1600);
    await cursorFade(page);
    await page.waitForTimeout(500);
  });

  // Visual editing: the toggle, what it renders, and the trip back.
  await video('visual-editing', async (page, mark) => {
    await openEditorViaLibrary(page);
    await compileSample(page);
    const editingMode = page.locator('[aria-label="Editing mode"]');
    await cursorAt(page, 520, 420);
    mark('start');
    await clipSay(page, 'Source mode shows the LaTeX you typed', 900);
    await page.waitForTimeout(500);
    await clipSay(page, 'Switch the editor to Visual', 350);
    await clipClick(page, editingMode.locator('button:has-text("Visual")'));
    await page.waitForSelector('.cm-vis-card, .cm-vis-chip, .cm-vis-math', { timeout: 8000 });
    await clipSay(page, 'Headings, styles, and math render in place', 600);
    // Up a little, or the caption lies on the equation it speaks of.
    await scrollSource(page, 190);
    mark('poster');
    await page.waitForTimeout(2000);
    // The clip dissolves back into its first frame, which starts at line 1.
    await scrollSource(page, 0);
    await clipSay(page, 'Back to Source: the file never changed', 350);
    await clipClick(page, editingMode.locator('button:has-text("Source")'));
    await page.waitForTimeout(1400);
    await cursorFade(page);
    await page.waitForTimeout(400);
  });

  // Focus mode: one shortcut in, the same shortcut out.
  await video('focus-mode', async (page, mark) => {
    await openEditorViaLibrary(page);
    await compileSample(page);
    await cursorAt(page, 560, 430);
    mark('start');
    await clipSay(page, 'Focus mode hides the chrome around your writing', 400);
    await clipChord(page, ['Ctrl', 'Shift', 'D'], 'D', { shift: true });
    await page.waitForSelector('button:has-text("Exit focus")');
    await page.waitForTimeout(900);
    mark('poster');
    await page.waitForTimeout(1000);
    await clipSay(page, 'The same shortcut brings the chrome back', 350);
    await clipChord(page, ['Ctrl', 'Shift', 'D'], 'D', { shift: true });
    await page.waitForTimeout(1300);
    await cursorFade(page);
    await page.waitForTimeout(400);
  });

  // Version history: the button, the list, and the diff before restoring.
  await video('version-history', async (page, mark) => {
    await openEditorViaLibrary(page);
    await cursorAt(page, 640, 320);
    mark('start');
    await clipSay(page, 'Typeward records versions as you save', 400);
    await clipClick(page, 'button[aria-label="Project history"]', { after: 500 });
    await page.waitForSelector('[role="group"][aria-label="Project history"]');
    await clipSay(page, 'Project history lists them newest first', 700);
    mark('poster');
    await page.waitForTimeout(900);
    await clipSay(page, 'Pick one to see what changed', 350);
    // The first one of yesterday, which is far enough from the current text.
    await clipClick(
      page,
      page.locator('[role="group"][aria-label="Project history"] button:has-text("main.tex")').nth(2),
      { after: 700 },
    );
    await clipSay(page, 'A read-only diff, before anything is restored', 600);
    await page.waitForTimeout(2000);
    await cursorFade(page);
    await page.waitForTimeout(400);
  });
}

// Importable (the sample data and the mock wiring are reused by debug
// harnesses); only the direct `node capture.mjs ...` run captures anything.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const what = process.argv[2] ?? 'all';
  if (what === 'all' || what === 'shots') await screenshots();
  if (what === 'all' || what === 'videos') await videos();
  console.log('console errors:', errors.length ? errors : 'none');
  console.log('done -> ', OUT);
}
