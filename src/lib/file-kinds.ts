/** Files the editor never opens as text. */
export const isBinaryFile = (path: string): boolean =>
  /\.(png|jpe?g|gif|pdf|eps|webp|bmp|ico|woff2?|ttf|otf|zip)$/i.test(path);

/** Sources and data files that are text for certain. */
export const isTextFile = (path: string): boolean =>
  /\.(tex|typ|md|markdown|bib|cls|sty|bst|def|ldf|fd|clo|cnf|txt|csv|json|ya?ml|toml)$/i.test(path);
