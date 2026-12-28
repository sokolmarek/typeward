/**
 * Per-project storage for DOI / arXiv lookups.
 *
 * DOI lookup isn't a "library" in the sense Zotero/Mendeley are — it's a
 * one-shot resolver that drops entries into a project-local
 * `.bib` file. The aggregator picks this file up alongside provider
 * exports and merges into `library.bib`.
 *
 * Path: `<project>/.typeward/citations/local.bib`. Lives inside the
 * project so per-project lookups don't bleed across projects.
 */

import { t } from "~/i18n";
import * as ipc from "~/ipc";
import type { Project } from "~/adapters/types";

import { isNotFoundError } from "~/lib/errors";

import { type ParsedEntry, dedupeBibTex, extractFields, parseBibTex, withKey } from "../bibtex";

export const LOCAL_REL_PATH = ".typeward/citations/local.bib";
export const LIBRARY_REL_PATH = ".typeward/citations/library.bib";

export async function readLocalAdditions(project: Project): Promise<string> {
  try {
    return await ipc.readProjectTextFile(project.rootPath, LOCAL_REL_PATH);
  } catch (e) {
    // A locked file is not an empty one: the next write would replace it.
    if (isNotFoundError(e)) return "";
    throw e;
  }
}

/**
 * Add an entry, unless the work is in there already. A key made of a name and a
 * year fits many papers, so the key alone does not say that it is the same one,
 * and another paper gets a letter after its key.
 */
export async function appendLocalAddition(
  project: Project,
  bibtex: string,
): Promise<{ added: boolean; key: string }> {
  const [entry] = parseBibTex(bibtex);
  if (!entry) throw new Error(t("The answer to this lookup has no BibTeX entry in it."));
  const existing = await readLocalAdditions(project);
  const local = parseBibTex(existing);
  const doiOf = (e: ParsedEntry) => extractFields(e.source).doi?.toLowerCase();
  const doi = doiOf(entry);
  const isSameWork = (e: ParsedEntry) => (doi ? doiOf(e) === doi : e.key === entry.key);

  const present = local.find(isSameWork);
  if (present) return { added: false, key: present.key };

  // An entry of a reference manager with the same key would win in library.bib.
  const library = await ipc
    .readProjectTextFile(project.rootPath, LIBRARY_REL_PATH)
    .catch(() => "");
  const taken = new Set(
    [...local, ...parseBibTex(library)].filter((e) => !isSameWork(e)).map((e) => e.key),
  );
  let key = entry.key;
  for (let n = 10; taken.has(key); n++) key = entry.key + n.toString(36);

  const { bibtex: merged } = dedupeBibTex([
    { providerId: "doi-local", bibtex: existing },
    { providerId: "doi-local-new", bibtex: withKey(entry.source, key) },
  ]);
  await ipc.writeProjectTextFile(project.rootPath, LOCAL_REL_PATH, merged);
  return { added: true, key };
}
