/**
 * App-wide mirror of the spelling and grammar reports, keyed by file path.
 *
 * Each editor lint pass (`src/lib/grammar/cm6.ts`) writes its report here so
 * surfaces outside the editor, the Logs panel's Spelling and grammar tab and the
 * status bar, can read a consolidated view without re-running the check. The
 * editor's `@codemirror/lint` state stays the source of truth for in-buffer
 * squiggles; this store is a read model for everything else.
 */

import { createSignal } from "solid-js";
import type * as ipc from "~/ipc";

export interface GrammarFileReport {
  file: string;
  items: ipc.GrammarDiagnostic[];
  /** Languages of the document, the main one first. */
  languages: string[];
  /** Those of them that need a dictionary first. */
  missing: string[];
  /** Most words are in none of the languages, so nothing is reported. */
  unclear: boolean;
}

/** Whether a file is not checked for want of a language to check it in. */
export const isUnchecked = (report: GrammarFileReport): boolean =>
  report.unclear || report.missing.includes(report.languages[0]);

const [reports, setReports] = createSignal<ReadonlyMap<string, GrammarFileReport>>(
  new Map(),
);

export { reports as grammarReports };

export function setGrammarFileReport(report: GrammarFileReport): void {
  setReports(new Map(reports()).set(report.file, report));
}

export function removeGrammarFileReport(file: string): void {
  if (!reports().has(file)) return;
  const next = new Map(reports());
  next.delete(file);
  setReports(next);
}

/** Drop the reports of all other files. */
export function keepGrammarReports(files: ReadonlySet<string>): void {
  setReports(new Map([...reports()].filter(([file]) => files.has(file))));
}

/** Take the matching issues out of every file. */
export function dropGrammarIssues(
  matches: (issue: ipc.GrammarDiagnostic) => boolean,
): void {
  for (const report of reports().values()) {
    const items = report.items.filter((issue) => !matches(issue));
    if (items.length < report.items.length) setGrammarFileReport({ ...report, items });
  }
}

export function clearGrammarReports(): void {
  if (reports().size > 0) setReports(new Map());
}

export function grammarTotalCount(): number {
  let total = 0;
  for (const report of reports().values()) total += report.items.length;
  return total;
}
