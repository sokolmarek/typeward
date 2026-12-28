/**
 * Reference-library aggregator.
 *
 * Walks every registered `CitationProvider`, concatenates `exportAllAsBibTex`
 * output, dedupes by citation key, and writes the result to
 * `<project>/.typeward/citations/library.bib`.
 *
 * The path is deliberately inside the project tree (not `<app_data>`) so:
 *   1. The compile provider's file walker auto-discovers it
 *      and enables BibTeX when any `.bib` is found.
 *   2. The project index (`index.rs`) and texlab read it, so `\cite{}`
 *      completes its keys.
 *   3. Per-project libraries stay isolated — different projects can bind
 *      different Zotero collections without cross-contamination.
 *
 * The file is rewritten on every refresh whose result differs from disk (an
 * identical result is a no-op so the language server doesn't reparse). A leading comment
 * marks it as auto-generated so users don't hand-edit and lose changes.
 *
 * It is also the last good export of each source: one that does not answer keeps
 * the entries it has in there, or closing Zotero would leave every citation of
 * the document undefined.
 */

import { t, tn } from "~/i18n";
import * as ipc from "~/ipc";
import type { Project } from "~/adapters/types";
import { describeIpcError, isNotFoundError } from "~/lib/errors";
import { recordError } from "~/lib/telemetry";
import { noteProjectFilesChanged } from "~/stores/index-store";

import { dedupeBibTex, entriesBySource } from "./bibtex";
import { LIBRARY_REL_PATH, readLocalAdditions } from "./doi-lookup/cache";
import { citationProviders } from "./registry";

export { LIBRARY_REL_PATH };

export interface RefreshResult {
  /** Number of providers whose exports succeeded. */
  providersOk: number;
  /** Number of providers that errored. Not fatal: their last entries stay. */
  providersFailed: number;
  /** Per-provider failure detail, for surfacing to the user. `kept` counts the
   *  entries that stay from an earlier refresh. */
  failures: Array<{ providerId: string; name: string; message: string; kept: number }>;
  /** Citation keys present in the final library. */
  totalKeys: number;
  /** Duplicate keys that were skipped (later occurrence dropped). */
  duplicates: string[];
}

/**
 * Refresh the project's cached library.bib from every registered provider.
 *
 * One failing provider does not block the others. The caller shows
 * `refreshProblem` for the ones that failed.
 */
export async function refreshLibraryBib(project: Project): Promise<RefreshResult> {
  const sources: Array<{ providerId: string; bibtex: string }> = [];
  const failures: RefreshResult["failures"] = [];
  let providersOk = 0;
  let unreadable: unknown = null;
  const existing = await ipc
    .readProjectTextFile(project.rootPath, LIBRARY_REL_PATH)
    .catch((e: unknown) => {
      if (!isNotFoundError(e)) unreadable = e;
      return null;
    });
  const previous = entriesBySource(existing ?? "");

  for (const provider of citationProviders()) {
    try {
      const bibtex = await provider.exportAllAsBibTex();
      if (bibtex.trim().length > 0) {
        sources.push({ providerId: provider.id, bibtex });
      }
      providersOk++;
    } catch (e) {
      const kept = previous.get(provider.id) ?? previous.get("") ?? [];
      if (kept.length > 0) {
        sources.push({
          providerId: provider.id,
          bibtex: kept.map((entry) => entry.source).join("\n\n"),
        });
      }
      failures.push({
        providerId: provider.id,
        name: provider.displayName,
        message: describeIpcError(e),
        kept: kept.length,
      });
      recordError("references-refresh", `provider ${provider.id} export failed`, e);
    }
  }

  // The entries to keep are in the file that could not be read. Writing it now
  // would drop them for good.
  if (failures.length > 0 && unreadable !== null) throw unreadable;

  // Project-local DOI / arXiv lookups live in their own file so they
  // survive across provider changes and aren't tied to any account.
  const local = await readLocalAdditions(project);
  if (local.trim().length > 0) {
    sources.push({ providerId: "doi-local", bibtex: local });
  }

  const { bibtex, duplicates } = dedupeBibTex(sources);

  // Content-address the write: the language server reparses library.bib on
  // every on-disk change, so a refresh that produced identical bytes (the
  // common case — nothing changed in Zotero since last time) must not touch the
  // file and spuriously invalidate texlab's parse.
  if (existing !== bibtex) {
    await ipc.writeProjectTextFile(project.rootPath, LIBRARY_REL_PATH, bibtex);
    // The watcher says nothing about this folder, and \cite completes from it.
    noteProjectFilesChanged();
  }

  return {
    providersOk,
    providersFailed: failures.length,
    failures,
    totalKeys: countKeys(bibtex),
    duplicates,
  };
}

/** What to tell the user about the sources that failed, or null when none did. */
export function refreshProblem(
  result: RefreshResult,
): { title: string; detail: string } | null {
  const { failures } = result;
  if (failures.length === 0) return null;
  const only = failures.length === 1;
  const lines = failures.map(({ name, message, kept }) => {
    const reason = /[.!?]$/.test(message) ? message : `${message}.`;
    const line = only ? reason : `${name}: ${reason}`;
    if (kept === 0) return line;
    const stay = tn(
      kept,
      "The citation from the last refresh is kept.",
      "The {n} citations from the last refresh are kept.",
    );
    return `${line} ${stay}`;
  });
  return {
    title: only
      ? t("{name} did not answer", { name: failures[0].name })
      : tn(
          failures.length,
          "{n} reference source did not answer",
          "{n} reference sources did not answer",
        ),
    detail: lines.join("\n"),
  };
}

function countKeys(bibtex: string): number {
  let count = 0;
  for (let i = 0; i < bibtex.length; i++) {
    if (bibtex[i] === "@" && /[A-Za-z]/.test(bibtex[i + 1] ?? "")) {
      const rest = bibtex.slice(i, i + 16).toLowerCase();
      if (
        !rest.startsWith("@string") &&
        !rest.startsWith("@preamble") &&
        !rest.startsWith("@comment")
      ) {
        count++;
      }
    }
  }
  return count;
}
