# Texts of the interface

Loads when you work under `src/i18n/`. `src/CLAUDE.md` has the rules for the whole frontend. The comment at the top of `index.ts` explains the notation.

- **The English text in the code is the key.** Rewording it orphans every translation of it, so change both in one piece of work. `npm run i18n` brings the catalogs in line with the code: a new text comes in empty, an unused one goes.
- **Pass whole sentences, with values.** Text put together from pieces cannot be translated: other languages order and inflect them. A number goes through `tn`, because Czech has three forms for it, and no sentence takes a noun as a value when the noun has to be inflected there.
- **`t` runs where the text is shown.** Called once at module level, or outside a tracked scope, it stays in the language of that moment. Tables hold `msg(...)`, and `tr` translates them on screen. `Msg` is a string, so the compiler does not notice a missing `tr`.
- **Nothing is decided by a shown text.** It changes with the language. Compare an id, or for an error from Rust the raw text of `ipcErrorText`.
- **What is stored or sent stays English**: files on disk, prompts, the console and the log of a build.
- **Dates, numbers, sizes and sorting come from `format.ts`**, never from `toLocaleString()` without a language, which follows the system instead of the app.
- **`backend.ts` recognizes the messages of Rust and Kotlin by their pattern.** Reword one there and here together; `scripts/i18n.test.ts` finds one that nobody says any more. A new message for the user gets its line.
- **What Rust shows by itself is in `src-tauri/src/language.rs`.** The webview only names the language, so that a page that took it over cannot word a question about trust.
- **A language with `draft: true` may lack texts**, which then show in English. The mark goes when a native speaker has read it all.

To add a language: a line in `languages.ts`, a table in `language.rs`, a file in `catalogs/`, then `npm run i18n`.
