# Stores

Loads when you work under `src/stores/`. `src/CLAUDE.md` has the rules for the whole frontend.

- **Only `settings-store.ts` writes `settings.json`.** When loading fails, the user's file is there and cannot be read, because Rust answers a missing file with defaults. The store tries again for a short time and then runs on defaults with saving switched off (`settingsLoadFailed()`), since one write would replace every real setting. A screen that calls `ipc.saveSettings` itself skips that check. Do not key saving on `settingsLoaded()`, and do not read `onboarded()` as an answer while loading has failed.
- **A saved setting with fixed choices goes through `validEnum(raw, allowed, fallback)`** when it is loaded, so a value from an older version becomes the default instead of an app without a theme.
- **State that belongs to one project is cleared in `resetWorkspace`** (`lib/open-project.ts`). A store that is not cleared shows the last project's data in the next one.
- **Several stores are part of the bundle that starts the app.** They may not import CodeMirror statically; `lsp-store.ts` loads `lib/lsp/cm6.ts` when it is needed.
- **`OpenFile` is a snapshot, not a handle.** Its `content` has the line endings of the file on disk, and `tabId` stays the same through a rename. `pendingSave()` finds the text to write by `tabId`.
- **`layout-mode.ts` chooses between the desktop and the tablet layout, per device.** `viewport-store.ts` answers for both what a pane does. In the desktop layout it knows three widths: three panes from 1024 px, two from 800, one below. `setActivePane()` changes the pane of the smallest. `cyclePane()` is for the swipe only.
