# Themes

Loads when you work under `src/themes/`. `theme-store.ts` holds the list of themes, `custom-themes.ts` the user's own.

- **A color with a new use needs its line in `contrast.ts`.** The contrast test measures only the pairs of text and surface listed there, for every built-in theme and accent. The note about custom themes reads the same list.
- **`public/boot-theme.js` is a classic script outside the bundle**, so the theme is set before the app loads, also in a release. The CSP forbids inline scripts, which is why it is a file. Together with `backgroundColor` in `tauri.conf.json` it prevents a bright flash in dark themes. Do not move it into the bundle.
- **`backdrop-filter` is switched off on macOS** (`utilities.css`), because the window server draws any element that has it as an opaque gray slab. The page itself still looks right in a snapshot or in the DOM, so **never check this kind of bug with `takeSnapshot`**. Surfaces that float carry `--color-popover-bg` instead, so that they stay readable without the blur.
- **No large blur on decoration.** WebKit makes `filter: blur()` with a big radius nearly invisible, and `blur(120px)` came out black. Stay at 40 px or less, or draw a gradient.
- WebKit before 18.0 needs `-webkit-backdrop-filter` next to `backdrop-filter`.
