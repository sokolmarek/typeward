import { language } from "./index";

/**
 * Numbers, dates and the order of names, in the language of the interface. The
 * locale of the system alone would put a Czech date into an English sentence.
 */

/** With the region of the system where that speaks the same language, as in en-GB. */
export function locale(): string {
  const own = language();
  return navigator.languages.find((tag) => tag.toLowerCase().split("-")[0] === own) ?? own;
}

// Kept, because making a formatter costs more than using it hundreds of times.
const kept = new Map<string, unknown>();
function keep<T>(kind: string, options: unknown, make: (locale: string) => T): T {
  const id = `${kind} ${locale()} ${JSON.stringify(options)}`;
  if (!kept.has(id)) kept.set(id, make(locale()));
  return kept.get(id) as T;
}

export const number = (n: number, options?: Intl.NumberFormatOptions): string =>
  keep("number", options, (l) => new Intl.NumberFormat(l, options)).format(n);

export const date = (at: number | Date, options: Intl.DateTimeFormatOptions): string =>
  keep("date", options, (l) => new Intl.DateTimeFormat(l, options)).format(at);

/** "a, b, and c" */
export const list = (items: readonly string[], options?: Intl.ListFormatOptions): string =>
  keep("list", options, (l) => new Intl.ListFormat(l, options)).format(items);

/** The order of an alphabet, without regard to capitals. For `Array.sort`. */
export const compare = (a: string, b: string): number =>
  keep("order", null, (l) => new Intl.Collator(l, { sensitivity: "accent" })).compare(a, b);

/** What a language is called, or `undefined` for a tag that nobody knows. */
export const nameOfLanguage = (tag: string): string | undefined =>
  keep(
    "languages",
    null,
    (l) => new Intl.DisplayNames([l], { type: "language", fallback: "none" }),
  ).of(tag);

const UNITS = ["B", "KB", "MB", "GB"];
/** "840 B", "1.5 MB". The space does not break, so that the unit stays with its number. */
export function bytes(n: number): string {
  let unit = 0;
  while (n >= 1024 && unit < UNITS.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${number(n, { maximumFractionDigits: unit > 0 && n < 100 ? 1 : 0 })}\u00a0${UNITS[unit]}`;
}
