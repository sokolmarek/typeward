/**
 * The spelling dictionaries on this device and the ones on offer, shared by the
 * settings card, the Spelling and grammar panel and the project settings.
 */

import { createSignal } from "solid-js";
import * as ipc from "~/ipc";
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
    notifyError("Couldn't list the dictionaries", describeIpcError(e));
  }
}

async function changed(): Promise<void> {
  await refreshDictionaries();
  languagesChanged();
}

export async function downloadDictionary(dictionary: ipc.SpellDictionary): Promise<void> {
  const { id, name } = dictionary;
  if (isDownloading(id)) return;
  setDownloading(new Set(downloading()).add(id));
  try {
    await ipc.spellDownloadDictionary(id);
    await changed();
  } catch (e) {
    notifyError(`Couldn't download the ${name} dictionary`, describeIpcError(e));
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
    notifyError(`Couldn't remove the ${dictionary.name} dictionary`, describeIpcError(e));
  }
  await changed();
}

export async function importDictionary(): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    title: "Choose a Hunspell dictionary",
    filters: [{ name: "Hunspell dictionary", extensions: ["dic", "aff"] }],
  });
  if (typeof picked !== "string") return;
  try {
    const tag = await ipc.spellImportDictionary(picked);
    await changed();
    notifySuccess(`${languageName(tag)} dictionary imported`);
  } catch (e) {
    notifyError("Couldn't import the dictionary", describeIpcError(e));
  }
}

const names = new Intl.DisplayNames(["en"], { type: "language" });

/** "Czech" for `cs`, "Brazilian Portuguese" for `pt-BR`. */
export function languageName(tag: string): string {
  // The names a webview has for regional languages differ from the list's.
  const listed = dictionaries().find((d) => d.id === tag);
  if (listed) return listed.name;
  try {
    return names.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

export const languageNames = (tags: string[]): string =>
  new Intl.ListFormat("en").format(tags.map(languageName));

export const isEnglish = (tag: string): boolean => tag.split("-")[0] === "en";

/** Whether a dictionary can judge text in `language`. A tag without a region
 *  stands for all of them. */
function serves(dictionary: ipc.SpellDictionary, language: string): boolean {
  const [base, region] = dictionary.id.split("-");
  const [wantedBase, wantedRegion] = language.split("-");
  return base === wantedBase && (!region || !wantedRegion || region === wantedRegion);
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

export const dictionarySize = ({ size }: ipc.SpellDictionary): string =>
  `${(size / 1_000_000).toFixed(1)} MB`;

/** What to know before downloading it: "3.8 MB · License: GPL". */
export function describeDictionary(dictionary: ipc.SpellDictionary): string {
  const size = dictionarySize(dictionary);
  return dictionary.license ? `${size} · License: ${dictionary.license}` : size;
}
