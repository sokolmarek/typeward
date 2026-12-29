# Visual editor for LaTeX

Loads when you work under `src/lib/visual/`. Source and Visual are two modes of one CodeMirror view over one document, the verbatim source. Visual is a StateField of decorations plus `atomicRanges`, built from a full-document parse in `parse/`. The parser is hand-rolled and does not use lezer.

## Invariants

- **Mounting and unmounting dispatch zero document changes.** Toggling the mode must never alter the file. The freeze test pins this.
- **Markup never renders on the page, not even at the cursor.** Two earlier versions revealed source inline, and that was their failure. Source appears only in the edit popover (`components/editor/visual/VisualPopover.tsx`, opened through an intent in `stores/visual-store.ts`), whose Apply is bounded and guarded by a snapshot.
- **Total coverage.** Every character is content, a hidden token, or part of a widget, asserted in development. Unknown constructs become chips or cards, and lone braces become warning chips.
- **`updateDoc` must equal a full reparse.** The incremental path splices at blank-line anchors, with a restart window that is safe when a lookahead fails. Keep the `updateDoc ≡ full reparse` property test passing whenever you touch `parse/`.
- **A command whose argument is prose must be a `StyleNode`, never a chip** (`INLINE_STYLES` and `WRAPPED_SECOND_ARG` in `scan-inline.ts`). The generic arm swallows up to two `{..}` arguments into one atomic widget, which makes that prose invisible, unsearchable and uneditable. This is the worst failure this module can have.
- **Keep the `never` exhaustiveness guards** in `coverBlock`, `coverInlines`, `walkBlocks` and `walkInlines`. A node kind that misses a `cover*` arm is reclassified as content and shows raw markup as live text, while `assertTotalCoverage` stays green.

## Borrowed text

- **Resolve text from outside a node's own span in `buildDecorations`, from the whole `Text`.** Never carry it in a parser node field. Examples are the title block's `\title`, `\author` and `\date`, and the preamble summary's `\documentclass`.
- The reason is that the incremental splice reuses untouched nodes verbatim (`mapBlock`'s default arm), so a borrowed field goes stale when its source changes elsewhere. `\title` is legal in the body, and the IEEE template puts it there, which is past the `dFromA < oldBodyStart` full-reparse guard. The fourth base document of the property test covers this.

## Editing

- Edits pass through a construct-aware keymap and a `transactionFilter`. The filter widens user deletions to the whole construct, so a wrapper pair is never orphaned, and it snaps selections out of atomic ranges, SyncTeX inverse jumps included.
- Typed TeX specials are escaped automatically, and `$` opens the math popover.
- **Whatever works on the visible text uses the shared kernel in `image.ts`.** The stock `Mod+F` cannot see visible text in this mode, so `search.ts` rebinds it to a search over that image. Every other way into the stock search (the bar of the tablet layout, `F3`) passes over the markup through the facet `notSearched` of `lib/editing/find.ts`. Without it, replacing "section" rewrites `\section` where nobody sees it.

## Rendering

- **KaTeX renders with `output: "html"`.** MathML output would put raw TeX back into the DOM.
- **Chips and ghost placeholders carry a human label, never markup.** Use `COMMAND_LABELS`, then `FILE_ARG_LABELS`, else the control word without its backslash, in `--font-sans`. Monospace is this codebase's signal for source, so a monospace label reads as a leak. `GHOST_LABEL` keeps internal `StyleKind` names off the page.
- **When a parse runs out of budget, map the previous decorations and reparse on idle.** Never clear them, because one cleared frame paints markup. Repeated aborts pause visual mode for the session (`visual-store`).

## Mounting

- The mode mounts through a compartment and a dynamic import in `CodeMirror.tsx`, so a toggle keeps undo history and the language server. It is deliberately not part of `editorKey`.
- Vim and Emacs keybindings are suspended in visual mode. Gutters and the active-line highlight are forced off, and wrapping on, at the prop level in `EditorPool.tsx`.
