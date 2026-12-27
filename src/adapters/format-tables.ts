import type { ProjectFormat } from "./types";

/**
 * Per-format prose/markup facts that feature UI needs. Keyed by an exhaustive
 * `Record<ProjectFormat, ...>` so adding a format fails to compile until every
 * table here is extended — the same lockstep guarantee FormatToolbar's snippet
 * table gives, applied to the branches that used to live inline in feature
 * components (citation insertion).
 */

const CITATION: Record<ProjectFormat, (key: string) => string> = {
  latex: (key) => `\\cite{${key}}`,
  typst: (key) => `@${key}`,
};

/** How a citation key is inserted into source for each format. */
export function citationSnippet(format: ProjectFormat, key: string): string {
  return CITATION[format](key);
}
