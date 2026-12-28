# LaTeX on tablets

Loads when you work under `src/providers/compile/`. The Rust half is `src-tauri/src/tablet_latex/`.

- **texlive-wasm runs on tablets only**, behind `isTauriMobile()`. `LatexAdapter` imports it when it compiles, so it never becomes part of the bundle that starts the desktop app.
- `texlive-wasm-passes.ts` decides which program runs next, `texlive-wasm-engine.ts` owns the one live engine, and `texlive-wasm-log.ts` reads the missing files out of the log.
- **Never give the engine a whole TeX tree.** It keeps every file in memory. Rust hands over the files of the project and the few package files that the document needs.
- **The assets come from the app's own origin.** The worker loads its code and the wasm by address, and the CSP allows no other. `npm run fetch:texlive` puts them into `mobile-assets/`, and `vite.config.ts` copies them into tablet builds only. The full set of packages is a separate download that the user starts (`stores/latex-packages-store.ts`).
- Only the npm module is called `@typeward/texlive-wasm`. The name of the engine and of the folders has no scope and must stay so.
