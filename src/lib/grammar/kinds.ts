/**
 * Harper `LintKind` → visual family mapping — the single source of truth for
 * how a grammar lint is colored, labelled, and grouped across the editor
 * underline, the tooltip chip, and the Problems panel.
 *
 * Four families, each bound to a status token:
 *  - spelling (`--color-err`, red)   — outright errors: misspellings, typos.
 *  - grammar  (`--color-warn`, amber) — structural: agreement, punctuation.
 *  - style    (`--color-ok`, green)   — advisory prose polish.
 *  - misc     (`--color-info`, blue)  — word choice / usage / regionalisms.
 *
 * The 20 keys below mirror Harper's `LintKind` enum. Anything Harper adds that
 * isn't listed degrades to `misc` (the blue, lowest-urgency bucket).
 */

import { type Msg, msg, t, tr } from "~/i18n";

export type GrammarFamily = "spelling" | "grammar" | "style" | "misc";

export interface GrammarFamilyMeta {
  /** In the language of the user. */
  readonly label: string;
  /** Theme token as a ready-to-use `var(--…)` reference. */
  cssVar: string;
}

export const GRAMMAR_FAMILIES: readonly GrammarFamily[] = [
  "spelling",
  "grammar",
  "style",
  "misc",
];

export const GRAMMAR_FAMILY_META: Record<GrammarFamily, GrammarFamilyMeta> = {
  spelling: {
    get label() {
      return t("Spelling");
    },
    cssVar: "var(--color-err)",
  },
  grammar: {
    get label() {
      return t("Grammar");
    },
    cssVar: "var(--color-warn)",
  },
  style: {
    get label() {
      return t("Style");
    },
    cssVar: "var(--color-ok)",
  },
  misc: {
    get label() {
      return t("Miscellaneous");
    },
    cssVar: "var(--color-info)",
  },
};

const KINDS: Record<string, { family: GrammarFamily; name: Msg } | undefined> = {
  Spelling: { family: "spelling", name: msg("Spelling") },
  Typo: { family: "spelling", name: msg("Typo") },
  Malapropism: { family: "spelling", name: msg("Malapropism") },
  Eggcorn: { family: "spelling", name: msg("Eggcorn") },

  Grammar: { family: "grammar", name: msg("Grammar") },
  Agreement: { family: "grammar", name: msg("Agreement") },
  BoundaryError: { family: "grammar", name: msg("Boundary Error") },
  Capitalization: { family: "grammar", name: msg("Capitalization") },
  Punctuation: { family: "grammar", name: msg("Punctuation") },

  Style: { family: "style", name: msg("Style") },
  Enhancement: { family: "style", name: msg("Enhancement") },
  Readability: { family: "style", name: msg("Readability") },
  Redundancy: { family: "style", name: msg("Redundancy") },
  Repetition: { family: "style", name: msg("Repetition") },
  Formatting: { family: "style", name: msg("Formatting") },

  WordChoice: { family: "misc", name: msg("Word Choice") },
  Miscellaneous: { family: "misc", name: msg("Miscellaneous") },
  Nonstandard: { family: "misc", name: msg("Nonstandard") },
  Regionalism: { family: "misc", name: msg("Regionalism") },
  Usage: { family: "misc", name: msg("Usage") },
};

export function familyForKind(kind: string): GrammarFamily {
  return KINDS[kind]?.family ?? "misc";
}

export function familyMetaForKind(kind: string): GrammarFamilyMeta {
  return GRAMMAR_FAMILY_META[familyForKind(kind)];
}

/** "WordChoice" -> "Word Choice", in the language of the user where Harper's name is known. */
export function humanizeKind(kind: string): string {
  const known = KINDS[kind];
  return known ? tr(known.name) : kind.replace(/([a-z])([A-Z])/g, "$1 $2");
}
