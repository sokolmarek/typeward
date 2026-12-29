import { selectAll, toggleComment } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  ClipboardPaste,
  Copy,
  History,
  ListTodo,
  MessageSquarePlus,
  ScanSearch,
  Scissors,
  SquareSlash,
  Table2,
  TextSelect,
} from "lucide-solid";
import { syncForwardFromCursor } from "~/commands/actions";
import { msg, t } from "~/i18n";
import { setFocusMode } from "~/stores/ui-store";
import { setRequestHistoryPanel } from "~/commands/palette-store";
import { getCommand } from "~/commands/registry";
import { describeIpcError } from "~/lib/errors";
import { formattingLanguageForPath } from "~/commands/format-actions";
import { pasteAsTable } from "~/lib/editing/paste";
import { inBackground } from "~/lib/in-background";
import { toLF } from "~/lib/reviews/lines";
import { notifyError } from "~/lib/toast";
import { activeFile, lastResult, project } from "~/stores/editor-store";
import {
  registerEditorMenuAction,
  type EditorMenuContext,
} from "./registry";

/**
 * The built-in editor context-menu actions. Clipboard runs through the Tauri
 * plugin because `navigator.clipboard.readText()` is unreliable in the
 * webview.
 *
 * Actions mutate via `ctx.view.state` read at run time — not the offsets
 * snapshotted into ctx at open — so a doc change between open and click can't
 * splice stale ranges. `ctx` fields feed the `when()`/`enabled()` predicates.
 */

/** What is selected, a line for each cursor that has something. */
const selectedText = ({ state }: EditorView): string =>
  state.selection.ranges
    .filter((range) => !range.empty)
    .map(({ from, to }) => state.sliceDoc(from, to))
    .join("\n");

const cut = async ({ view }: EditorMenuContext) => {
  const text = selectedText(view);
  if (!text) return;
  try {
    await writeText(text);
  } catch (e) {
    notifyError(t("Couldn't cut"), describeIpcError(e));
    return;
  }
  view.dispatch(view.state.replaceSelection(""));
  view.focus();
};

const copy = async ({ view }: EditorMenuContext) => {
  const text = selectedText(view);
  if (!text) return;
  try {
    await writeText(text);
  } catch (e) {
    notifyError(t("Couldn't copy"), describeIpcError(e));
  }
};

const paste = async ({ view }: EditorMenuContext) => {
  let text: string | null;
  try {
    text = await readText();
  } catch (e) {
    notifyError(t("Couldn't paste"), describeIpcError(e));
    return;
  }
  if (!text) return;
  // The document counts a Windows line ending as one character.
  view.dispatch(view.state.replaceSelection(toLF(text)), { scrollIntoView: true });
  view.focus();
};

let registered = false;

/** Idempotent — the menu component calls this once at module load. */
export function registerBaseEditorMenuActions(): void {
  if (registered) return;
  registered = true;

  registerEditorMenuAction({
    id: "editor.cut",
    label: msg("Cut"),
    icon: Scissors,
    group: "clipboard",
    order: 0,
    enabled: (ctx) => ctx.hasSelection,
    run: cut,
  });
  registerEditorMenuAction({
    id: "editor.copy",
    label: msg("Copy"),
    icon: Copy,
    group: "clipboard",
    order: 1,
    enabled: (ctx) => ctx.hasSelection,
    run: copy,
  });
  registerEditorMenuAction({
    id: "editor.paste",
    label: msg("Paste"),
    icon: ClipboardPaste,
    group: "clipboard",
    order: 2,
    run: paste,
  });
  registerEditorMenuAction({
    id: "editor.pasteAsTable",
    label: msg("Paste as table"),
    icon: Table2,
    group: "clipboard",
    order: 2.5,
    when: () => formattingLanguageForPath(activeFile()?.relPath ?? "") !== null,
    run: ({ view }) => pasteAsTable(view),
  });
  registerEditorMenuAction({
    id: "editor.selectAll",
    label: msg("Select all"),
    icon: TextSelect,
    group: "clipboard",
    order: 3,
    run: ({ view }) => {
      selectAll(view);
      view.focus();
    },
  });

  registerEditorMenuAction({
    id: "editor.toggleComment",
    label: msg("Toggle comment"),
    icon: SquareSlash,
    group: "edit",
    // CM's toggleComment reads `commentTokens` language data (stex declares
    // `%`, our typst parser `//`) — gate on its presence so the item never
    // shows where the command would no-op (plain text).
    when: (ctx) =>
      ctx.view.state.languageDataAt(
        "commentTokens",
        ctx.view.state.selection.main.from,
      ).length > 0,
    run: ({ view }) => {
      toggleComment(view);
      view.focus();
    },
  });

  registerEditorMenuAction({
    id: "editor.addComment",
    label: msg("Add comment"),
    icon: MessageSquarePlus,
    group: "review",
    order: 0,
    enabled: (ctx) => ctx.hasSelection,
    run: () => inBackground(getCommand("review.addComment")?.run()),
  });
  registerEditorMenuAction({
    id: "editor.addTodo",
    label: msg("Add TODO"),
    icon: ListTodo,
    group: "review",
    order: 1,
    enabled: (ctx) => ctx.hasSelection,
    run: () => inBackground(getCommand("review.addTodo")?.run()),
  });

  registerEditorMenuAction({
    id: "editor.fileHistory",
    label: msg("Project history"),
    icon: History,
    group: "navigate",
    order: 0,
    run: () => {
      // The list hangs from the top bar.
      setFocusMode(false);
      setRequestHistoryPanel(true);
    },
  });
  registerEditorMenuAction({
    id: "editor.revealInPdf",
    label: msg("Reveal in PDF"),
    icon: ScanSearch,
    group: "navigate",
    order: 1,
    // Forward search needs a source file of the project's own format and a
    // compiled PDF to point into.
    when: (ctx) => ctx.language === project()?.format && !!lastResult()?.outputPath,
    run: () => inBackground(syncForwardFromCursor()),
  });
}
