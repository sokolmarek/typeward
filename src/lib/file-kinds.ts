/** Files the editor never opens as text. */
export const isBinaryFile = (path: string): boolean =>
  /\.(png|jpe?g|gif|pdf|eps|webp|bmp|ico|woff2?|ttf|otf|zip)$/i.test(path);

/** Sources and data files that are text for certain. */
export const isTextFile = (path: string): boolean =>
  /\.(tex|typ|md|markdown|bib|cls|sty|bst|def|ldf|fd|clo|cnf|txt|csv|json|ya?ml|toml)$/i.test(path);

/**
 * Dot files, Typeward's own folder included, and what a LaTeX compile leaves. A
 * `.bbl` stays in view: publishers ask for it.
 */
export const isHiddenInTree = (name: string): boolean =>
  name.startsWith(".") ||
  /\.(aux|bcf|blg|fdb_latexmk|fls|lof|log|lot|nav|out|run\.xml|snm|synctex\.gz|toc|vrb)$/i.test(name);
