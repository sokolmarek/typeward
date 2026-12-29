import {
  pickedCompletion,
  snippet as codeMirrorSnippet,
  type Completion,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import type { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { offerPackages } from "~/lib/editing/packages";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { type BuiltinSnippet, snippetName } from "./builtin";
import { revealText, toCodeMirrorSnippet, usesSelection } from "./template";

/**
 * Puts a snippet into the text, with the first place to fill in selected.
 *
 * In place of the trigger at `trigger`, or at the cursor. There, one that uses
 * the selection goes around it, and any other goes behind it: what somebody
 * wrote is not lost to a snippet that has no place for it.
 */
export function insertSnippet(
  view: EditorView,
  snippet: BuiltinSnippet,
  trigger?: { from: number; to: number; completion?: Completion },
): void {
  const { state } = view;
  if (state.readOnly) return;
  let { from, to } = trigger ?? state.selection.main;
  let selected = "";
  if (!trigger && usesSelection(snippet.body)) {
    const text = state.sliceDoc(from, to);
    selected = text.trim();
    if (selected) {
      from += text.length - text.trimStart().length;
      to = from + selected.length;
    }
  } else if (!trigger) {
    from = to;
  }
  const indent = /^\s*/.exec(state.doc.lineAt(from).text)![0];
  const dispatch = (hidden: Transaction): void => {
    let insert = "";
    hidden.changes.iterChanges((_fromA, _toA, _fromB, _toB, text) => {
      insert += text.toString();
    });
    view.dispatch({
      changes: { from, to, insert: revealText(insert) },
      selection: hidden.selection,
      effects: hidden.effects,
      scrollIntoView: true,
      userEvent: "input.complete",
      annotations: [
        // One step to undo, apart from what was typed just before.
        isolateHistory.of("full"),
        ...(trigger?.completion ? [pickedCompletion.of(trigger.completion)] : []),
      ],
    });
  };
  codeMirrorSnippet(toCodeMirrorSnippet(snippet.body, selected, indent))(
    { state, dispatch },
    null,
    from,
    to,
  );
  view.focus();
  if (snippet.needs) {
    inBackground(
      offerPackages(
        snippet.needs,
        t("Inserted {name}", { name: snippetName(snippet).toLowerCase() }),
      ),
    );
  }
}
