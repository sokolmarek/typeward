import type { FormattingLanguage } from "~/commands/format-actions";
import { msg, tr } from "~/i18n";
import table from "./symbols.json";

/**
 * A character of the symbol palette. The names are checked where they are used:
 * the LaTeX ones against KaTeX in the tests here, the Typst ones against the
 * compiler in the tests of `typst_engine/engine.rs`.
 */
export interface MathSymbol {
  char: string;
  /** Empty braces are where what the command applies to goes. */
  latex: string;
  /** Without one, the character itself is what Typst wants. */
  typst?: string;
  markdown?: string;
  /** What people call it, separated by commas. The first is its name. */
  words: string;
  /** The LaTeX package it comes from. */
  package?: string;
  /** Belongs in running text, so it goes in without dollar signs. */
  text?: boolean;
}

interface SymbolGroup {
  /** In the language of the user. */
  readonly label: string;
  symbols: MathSymbol[];
}

const LABELS = {
  greek: msg("Greek letters"),
  operators: msg("Operators"),
  relations: msg("Relations"),
  sets: msg("Sets and logic"),
  arrows: msg("Arrows"),
  calculus: msg("Sums, integrals and calculus"),
  brackets: msg("Brackets and dots"),
  letters: msg("Letters and shapes"),
  accents: msg("Accents and letter styles"),
  text: msg("Text and punctuation"),
};

export const SYMBOL_GROUPS: SymbolGroup[] = table.map(({ id, symbols }) => ({
  get label() {
    return tr(LABELS[id as keyof typeof LABELS]);
  },
  symbols,
}));

/** The empty argument of a command, as in `\hat{}` and `hat()`. */
export const HOLE_RE = /\{\}|\(\)/;

/** What the symbol is written as in a file of that language. */
export function symbolSource(symbol: MathSymbol, lang: FormattingLanguage): string {
  const { char, latex, typst = char } = symbol;
  if (lang === "typst") return typst;
  if (lang === "latex" || !symbol.text) return latex;
  // Markdown has no names for characters, and escapes the ones it reads.
  return symbol.markdown ?? (typst.startsWith("\\") ? typst : char);
}

/** The symbol's name as a label. */
export const symbolName = ({ words }: MathSymbol): string => {
  const name = words.split(",", 1)[0];
  return name[0].toUpperCase() + name.slice(1);
};

/** How well the symbol fits a query in lower case, less being better, or null. */
function fit(symbol: MathSymbol, query: string, asTyped: string): number | null {
  const { char, latex, typst = char } = symbol;
  const names = [char, latex, latex.replace(/^\\|\{\}$/g, ""), typst];
  if (names.includes(asTyped)) return 0;
  const phrases = symbol.words.split(", ");
  const known = [...names, ...phrases].map((name) => name.toLowerCase());
  if (known.includes(query)) return 1;
  if (known.some((name) => name.startsWith(query))) return 2;
  const words = known.flatMap((name) => name.split(/[\s.\\{}()]+/));
  const wanted = query.split(/\s+/);
  if (wanted.every((part) => words.some((word) => word.startsWith(part)))) return 3;
  return known.some((name) => name.includes(query)) ? 4 : null;
}

/**
 * The symbols that match what was typed: a command name with or without its
 * backslash, a Typst name, plain words, or the character. Of those that fit
 * equally well, the ones in `recent` come first.
 */
export function findSymbols(query: string, recent: readonly MathSymbol[]): MathSymbol[] {
  const asTyped = query.trim();
  const lower = asTyped.toLowerCase();
  const rank = (s: MathSymbol): number => {
    const at = recent.indexOf(s);
    return at < 0 ? recent.length : at;
  };
  return SYMBOL_GROUPS.flatMap((group) => group.symbols)
    .flatMap((symbol) => {
      const score = fit(symbol, lower, asTyped);
      return score === null ? [] : [{ symbol, score }];
    })
    .sort((a, b) => a.score - b.score || rank(a.symbol) - rank(b.symbol))
    .map(({ symbol }) => symbol);
}
