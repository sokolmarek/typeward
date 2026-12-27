/**
 * Which local files sync leaves alone when it looks for new ones to upload.
 *
 * The directory and extension lists are the source zip export's
 * (`TEMPLATE_SKIP_DIRS` and `is_build_artifact` in
 * `src-tauri/src/integrations/templates.rs`); `ignore.test.ts` fails when the
 * two drift apart. Files that are already synced are not affected: the rule
 * only decides what may be uploaded for the first time.
 */

import { parseConflictCopy } from "./conflict";

export const SKIPPED_DIRS = [".typeward", ".git", ".svn", ".hg", "node_modules"];

export const BUILD_ARTIFACT_EXTENSIONS = [
  "aux",
  "log",
  "out",
  "toc",
  "lof",
  "lot",
  "fls",
  "fdb_latexmk",
  "bbl",
  "blg",
  "bcf",
  "nav",
  "snm",
  "vrb",
];

/** Files the operating system scatters around. Every device writes its own. */
const OS_FILES = [".ds_store", "thumbs.db", "desktop.ini"];

export function isSkippedDir(name: string): boolean {
  return SKIPPED_DIRS.includes(name.toLowerCase());
}

/** True for a path inside a folder that sync does not look into, on either side. */
export function isInSkippedDir(relPath: string): boolean {
  return relPath.split("/").some(isSkippedDir);
}

/** True for paths that stay on this device even when the user saves them. */
export function isNeverUploaded(relPath: string): boolean {
  return isInSkippedDir(relPath) || parseConflictCopy(relPath) !== null;
}

/** True for a file that must not be uploaded just because it exists. */
export function isSyncIgnored(relPath: string): boolean {
  if (isNeverUploaded(relPath)) return true;
  const name = relPath.slice(relPath.lastIndexOf("/") + 1).toLowerCase();
  if (name.includes(".synctex") || OS_FILES.includes(name)) return true;
  const dot = name.lastIndexOf(".");
  return dot > 0 && BUILD_ARTIFACT_EXTENSIONS.includes(name.slice(dot + 1));
}

/**
 * The PDFs a compile writes. Every device produces its own, so uploading them
 * would end in a conflict after each pair of compiles.
 *
 * LaTeX writes `<source name>.pdf` to the project root; Tectonic and Typst
 * write it beside the root file. A PDF anywhere else is a figure.
 */
export function compiledPdfs(relPaths: Iterable<string>, rootFile?: string): Set<string> {
  const outputs = new Set<string>();
  for (const rel of relPaths) {
    if (/\.(tex|typ)$/i.test(rel)) outputs.add(pdfName(rel.slice(rel.lastIndexOf("/") + 1)));
  }
  if (rootFile) outputs.add(pdfName(rootFile.replace(/\\/g, "/")));
  return outputs;
}

function pdfName(source: string): string {
  return source.replace(/\.[^./]*$/, ".pdf");
}
