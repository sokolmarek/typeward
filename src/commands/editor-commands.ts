import type { EditorView } from "@codemirror/view";
import { activeFormattingLanguage } from "~/commands/format-actions";
import { openSymbols } from "~/commands/palette-store";
import { lspLanguageForFile } from "~/adapters/languages";
import type { EditorCommand } from "~/adapters/types";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { activeFile } from "~/stores/editor-store";
import { canRestartServer, restartServer, serverCapabilities } from "~/stores/lsp-store";
import { editorSettings } from "~/stores/settings-store";
import { visualEditing } from "~/stores/visual-store";

/**
 * Commands on the text in the source pane. They live here and not in a
 * CodeMirror keymap so that the palette and the shortcut list have them; the
 * editor drops its own binding for each key used here. CodeMirror is loaded
 * when one runs, because the registry fills before any editor exists.
 */
type Run = (view: EditorView) => unknown;

const sourceShown = (): boolean => {
  const file = activeFile();
  return getActiveEditorView() !== null && file !== null && !visualEditing(file.relPath);
};

const command = (
  id: string,
  title: string,
  subtitle: string,
  shortcut: string | undefined,
  load: () => Promise<Run>,
  when: () => boolean = sourceShown,
): EditorCommand => ({
  id: `editor.${id}`,
  title,
  subtitle,
  shortcut,
  group: "Editor",
  scope: "editor",
  when,
  run: async () => {
    const run = await load();
    const view = getActiveEditorView();
    if (view) await run(view);
  },
});

const folds = () => import("~/lib/editing/folding");
const cursors = () => import("@codemirror/commands");

/** The language server of the open file's language, if it has one. */
const activeServer = () => {
  const file = activeFile();
  return file && lspLanguageForFile(file.relPath);
};

export const EDITOR_COMMANDS: EditorCommand[] = [
  {
    ...command(
      "findInFile",
      "Find in file",
      "Find and replace text in the open file",
      undefined,
      async () => (await import("@codemirror/search")).openSearchPanel,
    ),
    aliases: ["search", "replace"],
  },
  {
    ...command(
      "toggleComment",
      "Toggle comment",
      "Turn the selected lines into comments, or back into text",
      undefined,
      async () => (await cursors()).toggleComment,
    ),
    aliases: ["comment out", "uncomment"],
  },
  command(
    "undo",
    "Undo",
    "Take back the last change to the open file",
    undefined,
    async () => (await cursors()).undo,
    () => getActiveEditorView() !== null && activeFile() !== null,
  ),
  command(
    "redo",
    "Redo",
    "Make the change again that was taken back last",
    undefined,
    async () => (await cursors()).redo,
    () => getActiveEditorView() !== null && activeFile() !== null,
  ),
  command(
    "selectAll",
    "Select all",
    "Select the whole file",
    undefined,
    async () => (await cursors()).selectAll,
    () => getActiveEditorView() !== null && activeFile() !== null,
  ),
  command(
    "goToDefinition",
    "Go to definition",
    "Open the place where the label, citation or command at the cursor is defined",
    "F12",
    async () => (await import("~/lib/editing/definition")).goToDefinition,
    () => getActiveEditorView() !== null && activeFile() !== null,
  ),
  command(
    "formatDocument",
    "Format document",
    "Tidy the layout of the source with the language server",
    "Alt+Shift+F",
    async () => (await import("~/lib/editing/format-document")).formatDocument,
    () => {
      const server = activeServer();
      return !!server && sourceShown() && !!serverCapabilities(server)?.documentFormattingProvider;
    },
  ),
  command(
    "pasteAsTable",
    "Paste as table",
    "Turn cells copied from a spreadsheet into a table",
    undefined,
    async () => (await import("~/lib/editing/paste")).pasteAsTable,
    () => getActiveEditorView() !== null && activeFormattingLanguage() !== null,
  ),
  command(
    "insertSymbol",
    "Insert symbol",
    "Find a Greek letter, an arrow, an operator or another character by its name",
    "Mod+Shift+S",
    async () => openSymbols,
    () => getActiveEditorView() !== null && activeFormattingLanguage() !== null,
  ),
  {
    id: "editor.restartLanguageServer",
    title: "Restart language server",
    subtitle: "Start texlab or tinymist again, for example after installing it",
    group: "Editor",
    scope: "global",
    when: () => {
      const server = activeServer();
      return !!server && canRestartServer(server);
    },
    run: async () => {
      const server = activeServer();
      if (server) await restartServer(server);
    },
  },
  command(
    "fold",
    "Fold section or block",
    "Hide the innermost section, environment or block around the cursor",
    "Mod+Shift+[",
    async () => (await folds()).foldAtCursor,
  ),
  command(
    "unfold",
    "Unfold section or block",
    "Show what is folded on the line of the cursor",
    "Mod+Shift+]",
    async () => (await folds()).unfoldCode,
  ),
  command(
    "foldAll",
    "Fold all",
    "Hide the text under every heading and in every environment",
    "Mod+Alt+[",
    async () => (await folds()).foldAll,
  ),
  command(
    "unfoldAll",
    "Unfold all",
    "Show all of the text again",
    "Mod+Alt+]",
    async () => (await folds()).unfoldAll,
  ),
  command(
    "addCursorAbove",
    "Add cursor above",
    "Type on this line and the one above it at once",
    "Mod+Alt+ArrowUp",
    async () => (await cursors()).addCursorAbove,
  ),
  command(
    "addCursorBelow",
    "Add cursor below",
    "Type on this line and the one below it at once",
    "Mod+Alt+ArrowDown",
    async () => (await cursors()).addCursorBelow,
  ),
  command(
    "selectNextOccurrence",
    "Select next occurrence",
    "Select the word, then add the next place it is used",
    "Mod+D",
    async () => (await import("@codemirror/search")).selectNextOccurrence,
    // Vim and Emacs have their own use for this key.
    () => sourceShown() && editorSettings().keybindings === "none",
  ),
  command(
    "selectAllOccurrences",
    "Select all occurrences",
    "Select every place the selected text or word is used in this file",
    "Mod+Shift+L",
    async () => (await import("~/lib/editing/several-cursors")).selectAllOccurrences,
  ),
];
