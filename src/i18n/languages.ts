/**
 * The languages of the interface. The documents have languages of their own,
 * which this has nothing to do with.
 */
export const LANGUAGES = {
  en: { name: "English" },
  cs: { name: "Čeština", draft: true },
} as const satisfies Record<string, Language>;

interface Language {
  /** In the language itself, so that somebody who picked a wrong one gets back. */
  name: string;
  /** Nobody who speaks the language has read the texts yet. */
  draft?: true;
}

export type LanguageId = keyof typeof LANGUAGES;
export type LanguageSetting = "system" | LanguageId;

export const LANGUAGE_IDS = Object.keys(LANGUAGES) as LanguageId[];
export const languageOf = (id: LanguageId): Language => LANGUAGES[id];

/** The first language of the system that the app speaks, else English. */
export function systemLanguage(wanted: readonly string[] = navigator.languages): LanguageId {
  for (const tag of wanted) {
    const id = LANGUAGE_IDS.find((l) => l === tag.toLowerCase().split("-")[0]);
    if (id) return id;
  }
  return "en";
}
