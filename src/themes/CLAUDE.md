# Themes

Loads when you work under `src/themes/`. `theme-store.ts` holds the list of themes, `custom-themes.ts` the user's own.

- **A color with a new use needs its line in `contrast.ts`.** The contrast test measures only the pairs of text and surface listed there, for every built-in theme and accent. The note about custom themes reads the same list.
- **A new or retinted theme is also edited outside of this folder**: the imports in `src/styles.css`, the table in `public/boot-theme.js`, `BUILTIN_BASES`, `window_theme` and `background` in `themes.rs`. The tests there compare them. On macOS 26, `background` also colors the title bar. A light theme also sets `color-scheme: light`.
- **`public/boot-theme.js` is a classic script outside the bundle**, so the theme is set before the app loads, also in a release. The CSP forbids inline scripts, which is why it is a file. Together with `backgroundColor` in `tauri.conf.json` it prevents a bright flash in dark themes. Do not move it into the bundle.
- **`backdrop-filter` is switched off on macOS** (`utilities.css`), because the window server draws any element that has it as an opaque gray slab. The page itself still looks right in a snapshot or in the DOM, so **never check this kind of bug with `takeSnapshot`**. Surfaces that float carry `--color-popover-bg` instead, so that they stay readable without the blur.
- **The editor has no `backdrop-filter` on Linux** (`.still-backdrop` in `utilities.css`). WebKitGTK puts the whole window together again for every blink of a caret: the one of CodeMirror, and its own, which goes on blinking unseen below it. So a panel in the editor may have only the ambient light behind it. For the same reason nothing may animate without an end while the app is idle; `scripts/repo-rules.test.ts` holds the list of what does.
- **No large blur on decoration.** WebKit makes `filter: blur()` with a big radius nearly invisible, and `blur(120px)` came out black. Stay at 40 px or less, or draw a gradient.
- WebKit before 18.0 needs `-webkit-backdrop-filter` next to `backdrop-filter`.
