import type { GrammarSyntax } from "~/ipc";

/**
 * Editor language for a single file. This is per-FILE, not per-project: a
 * Typst or LaTeX project routinely contains `.md` and `.bib` files that each
 * need their own syntax highlighting, prose rules, and (non-)LSP routing.
 *
 * This module is the single source of truth for that dispatch — the editor
 * shell, CodeMirror, the grammar wiring, and the LSP wiring all derive from it
 * instead of each hand-maintaining a parallel extension->language table (the
 * old shape, where three near-identical mappers drifted independently).
 */
export type EditorLanguage = "latex" | "markdown" | "typst" | "plain";

/** Languages that ship a language server (texlab / tinymist). */
export type LspLanguage = "latex" | "typst";

const EXT_TO_LANGUAGE: Record<string, EditorLanguage> = {
  tex: "latex",
  bib: "latex",
  typ: "typst",
  md: "markdown",
  markdown: "markdown",
};

function extensionOf(relPath: string): string {
  const dot = relPath.lastIndexOf(".");
  return dot >= 0 ? relPath.slice(dot + 1).toLowerCase() : "";
}

export function languageForFile(relPath: string): EditorLanguage {
  return EXT_TO_LANGUAGE[extensionOf(relPath)] ?? "plain";
}

/**
 * Which right-pane preview a file drives: markdown files get the in-app HTML
 * preview, everything else the compiled-PDF viewer.
 */
export function previewKindForFile(relPath: string): "markdown" | "pdf" {
  return languageForFile(relPath) === "markdown" ? "markdown" : "pdf";
}

/**
 * Files the visual editor mode can render: LaTeX, and specifically `.tex` —
 * `.bib` shares the CM language but none of the visual constructs, so
 * parsing it buys nothing. Typst is deferred.
 */
export function isVisualEligibleFile(relPath: string): boolean {
  return (
    languageForFile(relPath) === "latex" &&
    relPath.toLowerCase().endsWith(".tex")
  );
}

const EXT_TO_PROSE: Record<string, GrammarSyntax> = {
  tex: "latex",
  typ: "typst",
  md: "markdown",
  markdown: "markdown",
  txt: "plain",
};

/**
 * How to find the prose of a file, or null for one without any. A bibliography,
 * a class file or a script holds names and code, all of it unknown to a
 * dictionary.
 */
export function proseSyntaxForFile(relPath: string): GrammarSyntax | null {
  return EXT_TO_PROSE[extensionOf(relPath)] ?? null;
}

const LANGUAGE_TO_LSP: Record<EditorLanguage, LspLanguage | null> = {
  latex: "latex",
  typst: "typst",
  markdown: null,
  plain: null,
};

export function lspLanguageForFile(relPath: string): LspLanguage | null {
  return LANGUAGE_TO_LSP[languageForFile(relPath)];
}

/** What the language server protocol calls the language of a file. */
export function lspDocumentLanguage(relPath: string): string {
  // Announced as LaTeX, texlab would read a bibliography as a document.
  return relPath.toLowerCase().endsWith(".bib") ? "bibtex" : languageForFile(relPath);
}

const LSP_LANGUAGES: readonly LspLanguage[] = ["latex", "typst"];

/**
 * Narrow an adapter's `languageId` to a known LSP language, or null when the
 * format ships no language server.
 */
export function asLspLanguage(id: string): LspLanguage | null {
  return (LSP_LANGUAGES as readonly string[]).includes(id)
    ? (id as LspLanguage)
    : null;
}
