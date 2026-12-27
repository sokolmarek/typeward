import type { ProjectFormat } from "./types";

/**
 * Per-format prose/markup facts that feature UI needs. Keyed by an exhaustive
 * `Record<ProjectFormat, ...>` so adding a format fails to compile until every
 * table here is extended — the same lockstep guarantee FormatToolbar's snippet
 * table gives, applied to the branches that used to live inline in feature
 * components (citation insertion).
 */

/** What Typst reads as one reference after an `@`. */
const TYPST_REFERENCE = /^[\p{XID_Continue}_:.-]*[\p{XID_Continue}_-]$/u;

const CITATION: Record<ProjectFormat, (key: string) => string> = {
  latex: (key) => `\\cite{${key}}`,
  typst: (key) =>
    TYPST_REFERENCE.test(key) ? `@${key}` : `#cite(label(${JSON.stringify(key)}))`,
};

/** How a citation key is inserted into source for each format. */
export function citationSnippet(format: ProjectFormat, key: string): string {
  return CITATION[format](key);
}
