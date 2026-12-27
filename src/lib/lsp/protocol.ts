import type { EditorView } from "@codemirror/view";

/** Positions and document addresses as the language server protocol has them. */

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export function lspPosToOffset(pos: LspPosition, view: EditorView): number | null {
  const doc = view.state.doc;
  if (pos.line >= doc.lines) return doc.length;
  const line = doc.line(pos.line + 1); // CM6 lines are 1-based
  return Math.min(line.from + pos.character, line.to);
}

export function cmOffsetToLspPos(offset: number, view: EditorView): LspPosition {
  const line = view.state.doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
}

export function pathToFileUri(absPath: string): string {
  // Windows: C:\foo\bar -> file:///C:/foo/bar
  // Unix: /foo/bar -> file:///foo/bar
  const normalized = absPath.replace(/\\/g, "/");
  // Escape the characters that would otherwise change the URI's *structure*
  // before parsing: `#`/`?` start a fragment/query, and a bare `%` followed by
  // hex digits would be read as an escape and decoded server-side into a
  // different path. Spaces and non-ASCII are left for the URL parser.
  const escaped = normalized
    .replace(/%/g, "%25")
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
  const raw = /^[a-zA-Z]:/.test(normalized)
    ? `file:///${escaped}`
    : `file://${escaped}`;
  // Round-trip through the WHATWG URL parser so the URI we register is already
  // in the normalized form a server re-serializes to. texlab/tinymist parse our
  // URI with Rust's `url` crate (same standard) and echo the normalized spelling
  // on publishDiagnostics; handing them an unencoded space meant their
  // `.../First%20Last/...` never string-equalled our raw-space URI and every
  // diagnostic was silently discarded.
  try {
    return new URL(raw).href;
  } catch {
    return raw;
  }
}

/**
 * Compare two document URIs for identity, tolerating equivalent spellings.
 * Percent-encoding sets differ between implementations (`@`, `!`, `(`… are
 * escaped by some and not others), so raw string equality is too strict for
 * matching a server notification to the document we opened.
 */
export function sameDocumentUri(a: string, b: string): boolean {
  if (a === b) return true;
  return canonicalUri(a) === canonicalUri(b);
}

function canonicalUri(uri: string): string {
  try {
    // Servers also differ in how they write a Windows drive.
    return decodeURIComponent(new URL(uri).href).replace(/^file:\/\/\/[a-z]:/, (drive) =>
      drive.toUpperCase().replace("FILE", "file"),
    );
  } catch {
    return uri;
  }
}

/** Where `uri` is inside the project at `rootUri`, or null when it is not. */
export function relPathInProject(uri: string, rootUri: string): string | null {
  const root = canonicalUri(rootUri).replace(/\/$/, "");
  const target = canonicalUri(uri);
  return target.startsWith(`${root}/`) ? target.slice(root.length + 1) : null;
}
