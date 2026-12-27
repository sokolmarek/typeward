import { EditorView } from "@codemirror/view";
import { claimedBy } from "~/commands/keyboard";
import { commands } from "~/commands/registry";

/**
 * Keeps the keys of the app's commands away from CodeMirror, whose own binding
 * for the same key would run as well: the keyboard router listens on the
 * window, further out. It follows the shortcuts the user chose, and a key that
 * a command gave up is CodeMirror's again.
 *
 * It has to come after the Vim and Emacs bindings, which take their keys before
 * the app does, and before every keymap.
 */
export const appKeys = EditorView.domEventHandlers({
  keydown: (event) => claimedBy(event, commands()) !== null,
});
