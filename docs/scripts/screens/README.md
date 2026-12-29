# App screenshot and clip capture

Captures the docs' app screenshots and demo clips by driving the real Typeward
frontend (the Vite dev server of the app) in a headless browser, with a mock of
the Tauri IPC injected into the page. The app itself is not changed.

## Setup

The tools are not dependencies of this project. Install them in a folder of your
own outside the repository, and name its `node_modules` in `NODE_PATH`:

```
npm i playwright ffmpeg-static
npx playwright install chromium
```

`playwright-core` works in place of `playwright` when you use an installed
browser. The clips still need the small ffmpeg of Playwright for the recording:
`npx playwright-core install ffmpeg`.

`postprocess.mjs` needs a full ffmpeg build. It uses the binary named by
`FFMPEG`, or `ffmpeg-static`. The ffmpeg of Playwright will not do: it is
compiled without the filters that trim the loop.

`make-pdf.mjs` needs `pdflatex` from a TeX distribution.

| Variable | Default | What it sets |
| --- | --- | --- |
| `CAPTURE_URL` | `http://localhost:1420` | Where the app is served |
| `CAPTURE_OUT` | `out/` in this folder | Where the raw captures go |
| `CAPTURE_CHANNEL` | The Chromium of Playwright | An installed browser: `msedge` or `chrome` |
| `FFMPEG` | `ffmpeg-static` | The full ffmpeg build |
| `LATEX` | `pdflatex` | The engine that sets the sample |

## Capture again

1. Start the frontend: `npm run dev` at the repository root (port 1420).
2. `node scripts/screens/make-pdf.mjs`, only after a change to `sample.mjs`.
   It sets the sample article with and without the sentence that the compile
   clip types, as `sample-edited.pdf` and `sample.pdf`.
3. `node scripts/screens/capture.mjs shots` takes the screenshots.
4. `node scripts/screens/capture.mjs videos` records the clips. Add a name
   (`videos focus-mode`) to record only one.
5. `node scripts/screens/annotate.mjs` makes the cropped and ringed pictures.
6. `node scripts/screens/postprocess.mjs` trims and encodes the clips straight
   into `public/videos/` and `src/assets/screens/clips/`.
7. Look at every file in `out/`, and at frames of every clip. Then copy
   `welcome.png` to `src/assets/screens/onboarding/` and the other PNGs to
   `src/assets/screens/app/`, without `templates-full.png` and
   `preview-full.png`, which only `annotate.mjs` needs.

`capture.mjs` has to report `console errors: none` at the end. A command that
the mock does not answer counts as an error there.

Do not edit `src/` during a capture. The dev server serves each file as it is at
that moment, and a half-finished edit stops the app.

Media convention: the app's **Lamplight** (dark) theme, a 1440x900 window, 2x
DPI. Clips record at 2x as well and ship downscaled to 1920 wide.

The app draws its own icon inline (`BrandMark`, on the first-run screen and in
the footer of the command palette), with the geometry and colors of the icon kit
copied in as literals. After a brand change, update `BrandMark.tsx` from the kit
first and then capture again.

## How it works

`mock.js` installs `window.__TAURI_INTERNALS__` before the app boots, so
`@tauri-apps/api` calls hit canned handlers instead of Tauri. The commands are
those of `src/ipc/index.ts` in the app. `capture.mjs` holds the sample data
(settings, four projects, the compile log, history entries) and drives each UI
state. The template cards come from `src-tauri/resources/templates/`.

`sample.mjs` holds the article, its earlier versions, and the clock. The app
always starts at that time (`NOW`), so "2h ago" and "Yesterday" read the same in
every capture, and the date on the page agrees with the app.

`overlay.js` draws what a screencast cannot: a pointer that travels to each
control before the real click lands, a click ripple, keycaps for every
shortcut, and a caption naming the current step. It is injected for clips only,
so the stills stay clean.

`postprocess.mjs` fixes what the recorder gets wrong. Recording starts when the
page is created, so every tape opens on a blank frame, the app's splash, and
the walk to the starting state, and ends parked on a static one; looping that
reads as buffering. The driver drops `start`, `poster` and `end` marks into
`out/doc-<name>.marks.json`, and the trim follows start and end. On a clip that
ends close to where it began (`visual-editing`, `focus-mode`) the last half
second dissolves back into the first frame so the loop restarts softly.
`compile-flow` and `version-history` end on a different app state, where
superimposing a rendered PDF on an empty pane, or a dialog on an editor,
double-prints the text and reads as a rendering fault, so those two cut instead
(see `LOOP_FADE`). Output is VP9 webm plus an H.264 mp4 for players without
WebM, plus a poster taken from the `poster` mark, the frame that shows the
feature, falling back to the trimmed clip's first frame for a clip that marks
none.

Gotchas encoded in the scripts, each learned the hard way:

- Chromium reserves some Ctrl chords (Ctrl+N), so app shortcuts are dispatched
  as synthetic keydown events on the focused element.
- `core.save` is editor-scoped: Ctrl+S does nothing unless CodeMirror actually
  has focus, so the compile clip clicks into the source first.
- Measure a click target only after scrolling it into view, or the pointer
  parks at pre-scroll coordinates while Playwright clicks somewhere off-frame.
- Stacked dialogs are escaped by reloading rather than unwinding.
- A context-level `deviceScaleFactor` does not reach the screencast; the clips
  get their 2x from `--force-device-scale-factor=2` on the browser itself. The
  context needs it too, or the preview draws the PDF at 1x.
- The popovers are translucent. Take the history panel before the first compile,
  or the text of the white page shows through the list.
- At 1440 pixels the preview toolbar keeps some of its controls in the **More**
  menu. `pdf-pane.png` comes from a second window with a wider preview.
