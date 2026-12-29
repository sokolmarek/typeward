import { isolateHistory } from "@codemirror/commands";
import { Facet, type ChangeSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { t } from "~/i18n";
import { changesBetween } from "~/lib/editing/replace-text";
import { notifyInfo } from "~/lib/toast";

/** The edits that format the document, or a string that says why there are none. */
export type DocumentFormatter = (view: EditorView) => Promise<ChangeSpec[] | string>;

export const documentFormatter = Facet.define<DocumentFormatter>();

export async function formatDocument(view: EditorView): Promise<void> {
  const format = view.state.facet(documentFormatter).at(0);
  if (!format) return;
  const { doc } = view.state;
  const edits = await format(view);
  if (typeof edits === "string") {
    notifyInfo(t("Nothing was formatted"), edits);
    return;
  }
  if (view.state.doc !== doc) {
    notifyInfo(
      t("Nothing was formatted"),
      t("The text changed in the meantime. Try it again."),
    );
    return;
  }
  // Servers may send the whole text back, which would throw the cursor away.
  const formatted = view.state.changes(edits).apply(doc);
  const changes = changesBetween(doc.toString(), formatted.toString());
  if (changes.length === 0) {
    notifyInfo(t("Already formatted"));
    return;
  }
  view.dispatch({
    changes,
    userEvent: "format",
    annotations: isolateHistory.of("full"),
  });
}
