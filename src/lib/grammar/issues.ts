/**
 * What a person can do about an issue, whether from the editor's tooltip, its
 * context menu or the panel: fix it, ignore it, or teach the dictionary a word.
 *
 * The checker reads the dictionary and the ignored issues itself, so CodeMirror
 * has no way of knowing that they changed. Its own `forceLinting` does nothing
 * for a document that has already been checked, which is why asking for another
 * look goes through an effect here.
 */

import { forEachDiagnostic, forceLinting, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { StateEffect } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { notifyError } from "~/lib/toast";
import { dropGrammarIssues } from "~/stores/grammar-store";

/** An underline in the editor, with the issue it stands for. */
export interface GrammarCmDiagnostic extends Diagnostic {
  issue: ipc.GrammarDiagnostic;
}

const recheck = StateEffect.define<null>();

export const asksForRecheck = (update: ViewUpdate): boolean =>
  update.transactions.some((tr) => tr.effects.some((e) => e.is(recheck)));

/** Every editor with the checker on. The background tabs stay mounted. */
const views = new Set<EditorView>();

export const trackCheckedView = ViewPlugin.define((view) => {
  views.add(view);
  return { destroy: () => views.delete(view) };
});

/** Check an open file again, now. */
export function recheckView(view: EditorView): void {
  if (!views.has(view)) return;
  view.dispatch({ effects: recheck.of(null) });
  forceLinting(view);
}

/** Check every open file again, now. */
export function recheckGrammar(): void {
  for (const view of views) recheckView(view);
}

const MAX_SUGGESTIONS = 5;

/**
 * What the flagged text could become. For a misspelled word that takes a search
 * through the dictionaries, so only ask once somebody looks at the issue.
 */
export async function suggestionsFor(issue: ipc.GrammarDiagnostic): Promise<string[]> {
  const { word, replacements } = issue;
  if (!word) return replacements.slice(0, 3);
  // Nothing to say about a failure: there are no suggestions then.
  const found = await ipc.spellSuggest(word).catch(() => []);
  return [...new Set([...replacements, ...found])].slice(0, MAX_SUGGESTIONS);
}

export interface LiveIssue {
  issue: ipc.GrammarDiagnostic;
  from: number;
  to: number;
}

/** The issues underlined in a view, where they are now. */
export function liveIssues(view: EditorView): LiveIssue[] {
  const found: LiveIssue[] = [];
  forEachDiagnostic(view.state, (d, from, to) => {
    const { issue } = d as Partial<GrammarCmDiagnostic>;
    if (issue) found.push({ issue, from, to });
  });
  return found;
}

function dropIssues(matches: (issue: ipc.GrammarDiagnostic) => boolean): void {
  dropGrammarIssues(matches);
  for (const view of views) {
    const kept: Diagnostic[] = [];
    let dropped = false;
    forEachDiagnostic(view.state, (d, from, to) => {
      const { issue } = d as Partial<GrammarCmDiagnostic>;
      if (issue && matches(issue)) dropped = true;
      else kept.push({ ...d, from, to });
    });
    if (dropped) view.dispatch(setDiagnostics(view.state, kept));
  }
}

/** Hide the matching issues at once, and bring them back if `save` fails. */
async function settle(
  matches: (issue: ipc.GrammarDiagnostic) => boolean,
  save: () => Promise<void>,
  failure: string,
): Promise<void> {
  dropIssues(matches);
  try {
    await save();
  } catch (e) {
    notifyError(failure, describeIpcError(e));
  }
  recheckGrammar();
}

export const ignoreIssue = (issue: ipc.GrammarDiagnostic): Promise<void> =>
  settle(
    (other) => other.contextHash === issue.contextHash,
    () => ipc.grammarIgnoreLint(issue.contextHash),
    "Couldn't ignore this issue",
  );

export const addToDictionary = (word: string): Promise<void> =>
  settle(
    (issue) => issue.word === word,
    () => ipc.grammarAddWord(word),
    `Couldn't add "${word}" to the dictionary`,
  );

/** An empty replacement takes the text out. */
export const replacementLabel = (replacement: string): string => replacement || "Remove";

export function applyReplacement(
  view: EditorView,
  from: number,
  to: number,
  replacement: string,
): void {
  view.dispatch({ changes: { from, to, insert: replacement }, userEvent: "input.complete" });
  forceLinting(view);
}
