import { type JSX, createEffect, createRoot, createSignal } from "solid-js";
import { recordError } from "~/lib/telemetry";
import {
  LANGUAGE_IDS,
  type LanguageId,
  type LanguageSetting,
  systemLanguage,
} from "./languages";

/**
 * The texts of the interface in the language of the user.
 *
 * The English text stands in the code and is also what a translation is found
 * by, so English needs no catalog and a text without a translation still says
 * something. `{name}` takes a value. What follows "##" is a note that tells two
 * uses of a word apart ("Open##a file that is open"), and is never shown.
 *
 * A literal brace cannot be written: hand TeX code in as a value.
 * scripts/i18n.test.ts checks the catalogs against the code.
 */

type Names<S extends string> = S extends `${string}{${infer N}}${infer Rest}`
  ? N | Names<Rest>
  : never;
type Tags<S extends string> = S extends `${string}</${infer N}>${infer Rest}`
  ? N | Tags<Rest>
  : never;
export type Values = Record<string, string | number>;
type Needs<N extends string> = [N] extends [never] ? [] : [values: Record<N, string | number>];
/** Rejects a text that is only known when the app runs. */
type Literal<S extends string> = string extends S ? never : S;

declare const marked: unique symbol;
/** An English text in a table, which `tr` translates when it is shown. */
export type Msg = string & { readonly [marked]: true };

export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Catalog = Record<string, string | PluralForms>;

const STORAGE_KEY = "typeward.language";
const loaders = import.meta.glob<Catalog>("./catalogs/*.json", { import: "default" });

export const isLanguageSetting = (raw: unknown): raw is LanguageSetting =>
  raw === "system" || LANGUAGE_IDS.includes(raw as LanguageId);

function stored(): LanguageSetting {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return isLanguageSetting(raw) ? raw : "system";
  } catch {
    return "system";
  }
}

const [languageSetting, setSetting] = createSignal<LanguageSetting>(stored());
const [shown, setShown] = createSignal<{ id: LanguageId; catalog: Catalog; plural: Intl.PluralRules }>({
  id: "en",
  catalog: {},
  plural: new Intl.PluralRules("en"),
});
export { languageSetting };
/** The language on screen, as a BCP-47 tag. */
export const language = (): LanguageId => shown().id;

let wanted: LanguageId = "en";

/** Never rejects: without its catalog the app goes on in the language it has. */
async function show(id: LanguageId): Promise<void> {
  wanted = id;
  try {
    const catalog = id === "en" ? {} : await loaders[`./catalogs/${id}.json`]();
    if (wanted === id) setShown({ id, catalog, plural: new Intl.PluralRules(id) });
  } catch (e) {
    recordError("language", `loading the texts for "${id}" failed`, e);
  }
}

const resolve = (s: LanguageSetting): LanguageId => (s === "system" ? systemLanguage() : s);

/** Loads the language of the last session. Runs before the first screen. */
export const startLanguage = (): Promise<void> => show(resolve(languageSetting()));

export function setLanguage(raw: string): Promise<void> {
  const next = isLanguageSetting(raw) ? raw : "system";
  setSetting(next);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* the settings file has it too */
  }
  return show(resolve(next));
}

if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    show(resolve(languageSetting())).catch((e) => recordError("language", "could not load the language", e));
  });
  createRoot(() => createEffect(() => (document.documentElement.lang = language())));
}

/** The text without its note. */
export const english = (message: string): string => {
  const note = message.lastIndexOf("##");
  return note < 0 ? message : message.slice(0, note);
};
const fill = (text: string, values?: Values): string =>
  values
    ? text.replace(/\{(\w+)\}/g, (all, name: string) => String(values[name] ?? all))
    : text;

function find(message: string): string {
  const found = shown().catalog[message];
  return typeof found === "string" && found ? found : english(message);
}

/** The text in the language of the user. */
export const t = <const S extends string>(
  message: Literal<S>,
  ...[values]: Needs<Names<S>>
): string => fill(find(message), values);

/** Marks a text of a table that is made before the language is known. */
export const msg = <const S extends string>(message: Literal<S>): Msg => message as string as Msg;
/** A name that somebody chose, where a `Msg` is asked for. It has a note, which
 *  no text of a catalog has, so it stays as it is even if it is called "Table". */
export const verbatim = (text: string): Msg => `${text}##` as Msg;
/** Translates such a text where it is shown. */
export const tr = (message: Msg, values?: Values): string => fill(find(message), values);

/** A text about a number. `{n}` is the number the way the language writes it. */
export function tn<const S extends string>(
  n: number,
  one: string,
  many: Literal<S>,
  ...[values]: Needs<Exclude<Names<S>, "n">>
): string {
  const { id, catalog, plural } = shown();
  const forms = catalog[many];
  const form = plural.select(n);
  const text =
    typeof forms === "object" ? (forms[form] ?? forms.other) : undefined;
  return fill(text || english(n === 1 ? one : many), {
    ...(values as Values | undefined),
    n: n.toLocaleString(text ? id : "en"),
  });
}

/** A text with elements inside: `rich("Get <a>TeX Live</a>", { a: (text) => … })`. */
export function rich<const S extends string>(
  message: Literal<S>,
  tags: Record<Tags<S>, (text: string) => JSX.Element>,
  ...[values]: Needs<Names<S>>
): JSX.Element {
  // The text is cut before it is filled, so a value cannot bring a tag along.
  const parts = find(message).split(/<(\w+)>(.*?)<\/\1>/);
  const out: JSX.Element[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    out.push(fill(parts[i], values));
    const tag = parts[i + 1] as Tags<S> | undefined;
    if (tag !== undefined) out.push(tags[tag](fill(parts[i + 2], values)));
  }
  return out;
}
