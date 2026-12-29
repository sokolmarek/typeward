/**
 * Conflict resolution helper for cloud sync.
 *
 * When a file changed on both sides since the last successful sync, the
 * engine picks the newer mtime as the winner and writes the loser to
 * `<name>.conflict-<ISO>.<ext>` next to the original. The user can then
 * inspect the loser via the ConflictResolverDialog.
 *
 * Rationale for newest-wins (vs a 3-way merge): we're dealing with
 * arbitrary binary + text files, and a wrong merge would silently
 * corrupt content. Preserving both copies keeps the user in control;
 * the .conflict-* suffix is a visible-in-FileTree breadcrumb.
 */

import type { SyncConflict } from "~/integrations/types";

/** Side whose content should land at the canonical path. Ties go to local. */
export function decideConflict(localMtime: number, remoteMtime: number): "local" | "remote" {
  return localMtime >= remoteMtime ? "local" : "remote";
}

/**
 * Insert `.conflict-<ISO>` before the extension.
 *
 *   "main.tex"          → "main.conflict-2026-05-22T18-30-00Z.tex"
 *   "fig/diagram.png"   → "fig/diagram.conflict-2026-05-22T18-30-00Z.png"
 *   "Makefile"          → "Makefile.conflict-2026-05-22T18-30-00Z"
 */
export function suffixWithConflict(relPath: string, atMs: number): string {
  const iso = new Date(atMs).toISOString().replace(/[:.]/g, "-");
  const lastSlash = Math.max(relPath.lastIndexOf("/"), relPath.lastIndexOf("\\"));
  const dir = lastSlash >= 0 ? relPath.slice(0, lastSlash + 1) : "";
  const base = lastSlash >= 0 ? relPath.slice(lastSlash + 1) : relPath;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return `${dir}${base}.conflict-${iso}`;
  }
  const stem = base.slice(0, dot);
  const ext = base.slice(dot);
  return `${dir}${stem}.conflict-${iso}${ext}`;
}

const CONFLICT_COPY = /^(.+)\.conflict-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z(\.[^.]*)?$/;

/** The file a `.conflict-*` copy belongs to, or null for any other path. */
export function parseConflictCopy(relPath: string): string | null {
  const nameStart = Math.max(relPath.lastIndexOf("/"), relPath.lastIndexOf("\\")) + 1;
  const match = CONFLICT_COPY.exec(relPath.slice(nameStart));
  return match ? `${relPath.slice(0, nameStart)}${match[1]}${match[2] ?? ""}` : null;
}

/**
 * What to keep when the user picks a side: the file as it is, or the conflict
 * copy. It depends on whose version the copy holds, which differs per conflict.
 */
export function fileToKeep(
  conflict: SyncConflict,
  choice: "mine" | "theirs",
): "original" | "copy" {
  return (choice === "mine") === (conflict.sidecarHolds === "local") ? "copy" : "original";
}

/**
 * Whether unsaved text in an open tab of the file goes with the version kept. It
 * was typed on top of the user's own version, so it belongs to that one.
 */
export function keepsUnsavedText(conflict: SyncConflict, keep: "original" | "copy"): boolean {
  if (conflict.sidecarHolds === "unknown") return keep === "original";
  return keep === fileToKeep(conflict, "mine");
}
