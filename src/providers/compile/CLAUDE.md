# LaTeX on tablets

Loads when you work under `src/providers/compile/`. The Rust half is `src-tauri/src/tablet_latex/`.

- **texlive-wasm runs on tablets only**, behind `isTauriMobile()`. `LatexAdapter` imports it when it compiles, so it never becomes part of the bundle that starts the desktop app.
- `texlive-wasm-passes.ts` decides which program runs next, `texlive-wasm-engine.ts` owns the one live engine, and `texlive-wasm-log.ts` reads the missing files out of the log.
- **Never give the engine a whole TeX tree.** It keeps every file in memory. Rust hands over the files of the project and the few package files that the document needs.
- **The assets come from the app's own origin.** The worker loads its code and the wasm by address, and the CSP allows no other. `npm run fetch:texlive` puts them into `mobile-assets/`, and `vite.config.ts` copies them into tablet builds only. The full set of packages is a separate download that the user starts (`stores/latex-packages-store.ts`).
- **Hyphenation patterns exist only inside the format**, which `scripts/texlive-format.mjs` builds with the engine itself. A package or a document cannot add a language later. pdfTeX writes a format even after errors, so the build reads its log and stops at the first one.
- **Only Czech and Slovak patterns may be under a copyleft licence.** `refusedPatterns` in `scripts/texlive-languages.mjs` checks every pattern file that TeX read and stops the build at any other. A language left out for that, or one that TeX Live has no patterns for, belongs into `WITHOUT_PATTERNS`: it needs empty patterns, because babel breaks the words of a language that the format does not know by American rules.
- **There is one font map, and it is ours** (`mergeFontMap` in `scripts/texlive-languages.mjs`). pdfTeX reads no other, so a package with fonts that is added to the assets needs its map lines there. A second line for a font is a warning in every document.
- **`texlive-wasm-language.ts` puts an index and a BibTeX list into the order of the document's language.** For an English document it must change nothing, and BibTeX is told so, because it would take the language of the tablet otherwise. makeindex runs without a style, so the letters in the made-up sort keys are never printed; a style with headings would print them.
- `FILES` in `scripts/fetch-texlive.lib.mjs` holds digests of the *unpacked* content for `.gz` files, because the compressed bytes depend on the Node version. After a change to the scripts, `node scripts/fetch-texlive.mjs --print-digests` prints the new ones.
- Only the npm module is called `@typeward/texlive-wasm`. The name of the engine and of the folders has no scope and must stay so.
