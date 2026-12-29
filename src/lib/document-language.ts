/**
 * The languages a new document can be set up for. Rust writes the lines that do
 * it and has the same list (`integrations/spell/document.rs`), because what the
 * webview sends must not reach a source file.
 */

import type { ProjectFormat } from "~/adapters/types";
import { compare, locale, nameOfLanguage } from "~/i18n/format";

const LANGUAGES =
  "en af ar be bg bs ca cs cy da de el es et eu fa fi fr ga gl he hi hr hu id is it ja ko lt lv mk nb nl nn pl pt-BR pt-PT ro ru sk sl sq sr sv th tr uk vi zh zh-TW".split(
    " ",
  );

/** In LaTeX these take another engine or fonts, not only a line of babel. */
const TYPST_ONLY = new Set("ar fa he hi ja ko th zh zh-TW".split(" "));

export const ENGLISH = "en";

export const hasDocumentLanguage = (format: ProjectFormat, tag: string): boolean =>
  LANGUAGES.includes(tag) && (format === "typst" || !TYPST_ONLY.has(tag));

/**
 * What a language is called. Many languages write these names small, so one at
 * the start of a line or of an option asks for a capital with "start".
 */
export function documentLanguageName(tag: string, place?: "start"): string {
  let name = tag;
  try {
    name = nameOfLanguage(tag) ?? tag;
  } catch {
    /* not a tag of a language */
  }
  return place ? name.charAt(0).toLocaleUpperCase(locale()) + name.slice(1) : name;
}

/** What to offer for a format: English, then the others by name. */
export function documentLanguages(format: ProjectFormat): { value: string; label: string }[] {
  const offered = LANGUAGES.filter((tag) => hasDocumentLanguage(format, tag)).map((tag) => ({
    value: tag,
    label: documentLanguageName(tag, "start"),
  }));
  const rank = (tag: string) => (tag === ENGLISH ? 0 : 1);
  return offered.sort((a, b) => rank(a.value) - rank(b.value) || compare(a.label, b.label));
}

/** The language of the system as one of the list: `cs-CZ` is `cs`, `zh-HK` is
 *  `zh-TW`. English when it is not there. */
export function systemDocumentLanguage(system = navigator.language): string {
  let found: Intl.Locale;
  try {
    found = new Intl.Locale(system).maximize();
  } catch {
    return ENGLISH;
  }
  const { language, script, region } = found;
  if (language === "pt") return region === "BR" ? "pt-BR" : "pt-PT";
  if (language === "zh") return script === "Hant" ? "zh-TW" : "zh";
  // The list has Serbian in Cyrillic only.
  if (language === "sr" && script === "Latn") return ENGLISH;
  const tag = language === "no" ? "nb" : language;
  return LANGUAGES.includes(tag) ? tag : ENGLISH;
}
