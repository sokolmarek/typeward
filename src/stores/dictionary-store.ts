/**
 * The spelling dictionaries on this device and the ones on offer, shared by the
 * settings card, the Spelling and grammar panel and the project settings.
 */

import { createSignal } from "solid-js";
import { language as shownLanguage, t } from "~/i18n";
import { list, number } from "~/i18n/format";
import * as ipc from "~/ipc";
import { documentLanguageName } from "~/lib/document-language";
import { describeIpcError } from "~/lib/errors";
import { languagesChanged } from "~/lib/grammar/issues";
import { notifyError, notifySuccess } from "~/lib/toast";

const [dictionaries, setDictionaries] = createSignal<ipc.SpellDictionary[]>([]);
const [downloading, setDownloading] = createSignal<ReadonlySet<string>>(new Set());

export { dictionaries };

export const isDownloading = (id: string): boolean => downloading().has(id);

export async function refreshDictionaries(): Promise<void> {
  try {
    setDictionaries(await ipc.spellDictionaries());
  } catch (e) {
    notifyError(t("Couldn't list the dictionaries"), describeIpcError(e));
  }
}

async function changed(): Promise<void> {
  await refreshDictionaries();
  languagesChanged();
}

export async function downloadDictionary(dictionary: ipc.SpellDictionary): Promise<void> {
  const { id } = dictionary;
  if (isDownloading(id)) return;
  setDownloading(new Set(downloading()).add(id));
  try {
    await ipc.spellDownloadDictionary(id);
    await changed();
  } catch (e) {
    notifyError(
      t("Couldn't download the {language} dictionary", { language: languageName(id) }),
      describeIpcError(e),
    );
  } finally {
    const rest = new Set(downloading());
    rest.delete(id);
    setDownloading(rest);
  }
}

export async function removeDictionary(dictionary: ipc.SpellDictionary): Promise<void> {
  try {
    await ipc.spellRemoveDictionary(dictionary.id);
  } catch (e) {
    notifyError(
      t("Couldn't remove the {language} dictionary", { language: languageName(dictionary.id) }),
      describeIpcError(e),
    );
  }
  await changed();
}

export async function importDictionary(): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    title: t("Choose a Hunspell dictionary"),
    filters: [{ name: t("Hunspell dictionary"), extensions: ["dic", "aff"] }],
  });
  if (typeof picked !== "string") return;
  try {
    const tag = await ipc.spellImportDictionary(picked);
    await changed();
    notifySuccess(t("{language} dictionary imported", { language: languageName(tag) }));
  } catch (e) {
    notifyError(t("Couldn't import the dictionary"), describeIpcError(e));
  }
}

/**
 * "Czech" for `cs`, "Brazilian Portuguese" for `pt-BR`. "start" is for a name
 * that starts a line or an option: see `documentLanguageName`.
 */
export function languageName(tag: string, place?: "start"): string {
  // The names a webview has for regional languages differ from the list's, which
  // is in English.
  const listed = shownLanguage() === "en" && dictionaries().find((d) => d.id === tag);
  return listed ? listed.name : documentLanguageName(tag, place);
}

export const languageNames = (tags: string[]): string =>
  list(tags.map((tag) => languageName(tag)));

export const isEnglish = (tag: string): boolean => tag.split("-")[0] === "en";

/** Whether a dictionary can judge text in `language`. A tag without a region
 *  stands for all of them. */
function serves(dictionary: ipc.SpellDictionary, language: string): boolean {
  // The same as `serves` in languages.rs. German of Germany stands for all German.
  const parts = (tag: string) => (tag === "de-DE" ? ["de"] : tag.split("-"));
  const [base, region] = parts(dictionary.id);
  const [wantedBase, wantedRegion] = parts(language);
  if (base !== wantedBase) return false;
  if (region && wantedRegion) return region === wantedRegion;
  // Another alphabet: the dictionary `sr` has no word of `sr-Latn`.
  return region !== undefined || wantedRegion !== "Latn";
}

/** Whether words in `language` can be looked up. Harper brings English along. */
export const hasDictionary = (language: string): boolean =>
  isEnglish(language) || dictionaries().some((d) => d.installed && serves(d, language));

/** The dictionaries to download for a language. Of several regions the one it
 *  names is enough, but a language with two alphabets leaves the choice open. */
export function offersFor(language: string): ipc.SpellDictionary[] {
  const offers = dictionaries().filter((d) => !d.installed && serves(d, language));
  const exact = offers.find((d) => d.id === language);
  const otherAlphabet = (id: string) => /-[A-Z][a-z]{3}$/.test(id);
  return exact ? offers.filter((d) => d === exact || otherAlphabet(d.id)) : offers;
}

const TENTHS = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
export const dictionarySize = ({ size }: ipc.SpellDictionary): string =>
  `${number(size / 1_000_000, TENTHS)}\u00a0MB`;

/** What to know before downloading it: "3.8 MB · License: GPL". */
export function describeDictionary(dictionary: ipc.SpellDictionary): string {
  const size = dictionarySize(dictionary);
  const { license } = dictionary;
  return license ? t("{size} · License: {license}", { size, license }) : size;
}
