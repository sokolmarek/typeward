# Frontend notes

Loads when you work under `src/`. The root `CLAUDE.md` has the project-wide rules. The rules of one area live next to its code: `commands/`, `components/pdf/`, `i18n/`, `integrations/cloud/`, `integrations/references/`, `lib/`, `lib/editing/`, `lib/visual/`, `providers/compile/`, `screens/editor/`, `stores/` and `themes/` have a `CLAUDE.md` of their own. **Read the one for your area too**, they are as binding as this one.

## Rules for every change

- **Show an IPC error with `describeIpcError`** (`lib/errors.ts`), not `String(e)`. Rust rejects with a plain string, which is the message. `recordError` only writes to the console; nothing is stored or sent.
- **Work that nobody waits for goes through `inBackground()`** (`lib/in-background.ts`), which shows a failure the work did not handle. The linter rejects a bare `void work()`. What the app repeats by itself ends in `.catch(recordError)` instead, or the same message comes up over and over.
- **Every text a user sees goes through `~/i18n`**: `t("…")` where it is shown, `msg("…")` and `tr` for tables, `tn` for numbers. `scripts/i18n.test.ts` finds what does not. `i18n/CLAUDE.md` has the rest.
- **UI text never writes a shortcut out.** The user can change every one, so take it from `shortcutOf` or `withShortcut` (`commands/registry.ts`).
- **A `Button` that waits for its own work takes `loading`, not `disabled`.** A disabled button loses the focus, which then falls to the page behind a dialog.
- **An `IconButton` that opens a popover needs `aria-expanded`**, or its tooltip can cover what it opened.
- **Pick files with `lib/pick-files.ts`**, not with the dialog plugin's `open()`, which answers with unusable addresses on Android. The same goes for `save()`: see `lib/export-project.ts`.
- **Size targets by `touchAffordances()`, layout by what `viewport-store.ts` answers** (`sidebarIsDrawer()`, `logsAreSheet()`, `panesAreChosen()`), never the other way round. A narrow window with a mouse is not a tablet. `paneTier()` alone is wrong in the tablet layout, which arranges its panes by itself.
- **`widgets/` is unmounted on purpose, not dead code.** It waits for the return of the dashboard, together with the `dashboard*` settings. Do not delete it.

## Seams

Read these before you add a format or an integration. Each exists so that the next one is an addition and not a rework.

- **`EditorAdapter`** (`adapters/<format>/`) is what differs per format: how to compile, and commands. `adapterFor()` in `commands/actions.ts` is the only mapping from a format to its adapter. `languageId` picks the language server in `lib/open-project.ts`, and a wrong value turns it off without any error. What is decided per file (language, prose syntax, server) is in `adapters/languages.ts` and `adapters/format-tables.ts`.
- **Integrations** (`integrations/`): `CitationProvider`, `CloudFsProvider` and `AiProvider` in `integrations/types.ts`. Each kind has a registry and an init module that follows `integrationsSettings()`. `App.tsx` starts them.
- **AI streaming** (`integrations/ai/stream.ts`): `aiStream(req, signal)` is an AsyncIterable over one Tauri event channel per answer, and stops the Rust side when the signal fires. **`integrations.ai.enabled` is off by default** on both sides, so no AI surface shows and no AI traffic leaves until the user turns it on. Do not flip that default.
- **Markdown files** show `MarkdownPreview` in place of the PDF. The render is sandboxed: relative images are rewritten, and `file:` addresses, paths out of the folder and unknown schemes are refused. `ALLOWED_URI_REGEXP` must keep `asset:`, which local images use everywhere except on Windows.
- **The Typst highlighter** (`adapters/typst/typst-language.ts`) is small on purpose. When the tokens of tinymist can be used, prefer them to growing this parser.

## macOS and WKWebView

The app is developed against WebView2. WKWebView is the engine of Safari, bound to the version of the system, from Safari 16.4 on.

- **Every `user-select` needs the `-webkit-` twin, and the container has to allow the selection, not only the text in it.** WebKit does not start a selection inside a subtree whose root forbids it, while Chromium does, so Windows hides the mistake. Every selectable surface under `body` needs the declaration on its root.
- **`backdrop-filter` is off on macOS**; `themes/CLAUDE.md` says why and what follows from it.
- `requestIdleCallback` does not exist there: use `lib/idle.ts`. A pinch on the trackpad arrives as `gesturestart` and `gesturechange`, never as Ctrl and the wheel.
- The browser's own zoom keys work on Windows only. Zoom is the commands `core.zoomIn`, `zoomOut` and `zoomReset`, which step the saved `uiScale`.

## Check

```
npm test            # one file: npx vitest run <path>
npm run typecheck
npm run lint
```
