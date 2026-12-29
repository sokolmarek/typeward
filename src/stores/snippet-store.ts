import { createSignal } from "solid-js";
import { activeFormattingLanguage, type FormattingLanguage } from "~/commands/format-actions";
import { t, tn } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError, ipcErrorText } from "~/lib/errors";
import { pickFiles } from "~/lib/pick-files";
import { isTauriAndroid } from "~/lib/platform";
import { BUILTIN_SNIPPETS, type BuiltinSnippet } from "~/lib/snippets/builtin";
import { notifyError, notifyInfo, notifySuccess } from "~/lib/toast";
import { activeFile } from "~/stores/editor-store";
import { visualEditing } from "~/stores/visual-store";

const [userSnippets, setUserSnippets] = createSignal<readonly ipc.Snippet[]>([]);
/** What of the stored file could not be used, a line each, in the words of Rust. */
const [snippetProblems, setSnippetProblems] = createSignal<readonly string[]>([]);
/** Whether `userSnippets` is what the file holds, so that it may be replaced. */
const [snippetsLoaded, setSnippetsLoaded] = createSignal(false);
export { snippetProblems, snippetsLoaded, userSnippets };

export async function loadSnippets(): Promise<void> {
  try {
    const { snippets, problems } = await ipc.snippetsLoad();
    setSnippetsLoaded(true);
    setUserSnippets(snippets);
    setSnippetProblems(problems);
  } catch (e) {
    setSnippetsLoaded(false);
    setSnippetProblems([ipcErrorText(e)]);
  }
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Store what `change` makes of the snippets. Each change waits for the one
 * before it, because the file is written as a whole.
 */
export function changeSnippets(
  change: (snippets: readonly ipc.Snippet[]) => readonly ipc.Snippet[],
): Promise<void> {
  const mine = last.then(async () => {
    if (!snippetsLoaded()) await loadSnippets();
    // Saving over a file that could not be read would be the end of it.
    if (!snippetsLoaded()) throw new Error(snippetProblems()[0]);
    setUserSnippets(await ipc.snippetsSave([...change(userSnippets())]));
    setSnippetProblems([]);
  });
  last = mine.catch(() => {});
  return mine;
}

/**
 * The language to offer snippets for in the open file. None in visual editing: a
 * place that stands twice is filled in with two cursors, and it has one.
 */
export const snippetLanguage = (): FormattingLanguage | null => {
  const file = activeFile();
  return file && !visualEditing(file.relPath) ? activeFormattingLanguage() : null;
};

/**
 * What can be inserted into a file of that language. A snippet of the user takes
 * the place of a built-in one with the same trigger.
 */
export function snippetsFor(lang: FormattingLanguage): BuiltinSnippet[] {
  const fits = (s: ipc.Snippet) => s.format === lang || s.format === "any";
  const own = userSnippets().filter(fits);
  const taken = new Set(own.map((s) => s.trigger));
  return [...own, ...BUILTIN_SNIPPETS.filter((s) => fits(s) && !taken.has(s.trigger))];
}

const filters = () => [{ name: t("Snippets"), extensions: ["json"] }];
const FILE_NAME = "typeward-snippets.json";

/** What two snippets have to share to be the same one. */
const contentOf = ({ name, trigger, body, format }: ipc.Snippet): string =>
  JSON.stringify({ name, trigger, body, format });

export async function importSnippets(): Promise<void> {
  try {
    const [picked] = await pickFiles("any", {
      title: t("Import snippets"),
      filters: filters(),
    });
    if (!picked) return;
    const { snippets, problems } = await ipc.snippetsReadFile(picked);
    let added = 0;
    await changeSnippets((have) => {
      const known = new Set(have.map(contentOf));
      const fresh = snippets.filter((s) => {
        const content = contentOf(s);
        return !known.has(content) && known.add(content);
      });
      added = fresh.length;
      return [...have, ...fresh.map((s) => ({ ...s, id: crypto.randomUUID() }))];
    });
    const same = snippets.length - added;
    const rest = [
      ...(same > 0 ? [tn(same, "{n} was there already.", "{n} were there already.")] : []),
      ...problems.map(describeIpcError),
    ].join("\n");
    const title = tn(added, "Imported {n} snippet", "Imported {n} snippets");
    if (problems.length > 0) notifyInfo(title, rest);
    else notifySuccess(title, rest || undefined);
  } catch (e) {
    notifyError(t("Couldn't import the snippets"), describeIpcError(e));
  }
}

/** False when no place was picked. */
async function saveAs(text: string): Promise<boolean> {
  if (isTauriAndroid()) return ipc.exportText(text, FILE_NAME);
  const { save } = await import("@tauri-apps/plugin-dialog");
  const target = await save({ defaultPath: FILE_NAME, filters: filters() });
  if (!target) return false;
  const { writeFile } = await import("@tauri-apps/plugin-fs");
  await writeFile(target, new TextEncoder().encode(text));
  return true;
}

export async function exportSnippets(): Promise<void> {
  try {
    const snippets = userSnippets().map((s): unknown => JSON.parse(contentOf(s)));
    if (!(await saveAs(`${JSON.stringify({ snippets }, null, 2)}\n`))) return;
    notifySuccess(tn(snippets.length, "Exported {n} snippet", "Exported {n} snippets"));
  } catch (e) {
    notifyError(t("Couldn't export the snippets"), describeIpcError(e));
  }
}
