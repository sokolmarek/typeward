import { EmacsHandler, emacs } from "@replit/codemirror-emacs";
import { COMPILE_COMMAND_IDS, getCommand, shortcutOf } from "~/commands/registry";
import { dispatchCommand } from "~/commands/run";
import { matches } from "~/lib/shortcuts";

/**
 * Someone who chose Emacs wants its keys in the source pane, also where the app
 * has a shortcut on the same ones. These stay the app's, or there would be no
 * way to them from the keyboard.
 */
const KEPT_COMMANDS = ["core.togglePalette", ...COMPILE_COMMAND_IDS];

const isKept = (event: KeyboardEvent): boolean =>
  KEPT_COMMANDS.some((id) => {
    const shortcut = shortcutOf(id);
    return shortcut !== undefined && matches(event, shortcut);
  });

const handleKeyboard = EmacsHandler.prototype.handleKeyboard;
EmacsHandler.prototype.handleKeyboard = function (event) {
  if (isKept(event)) {
    this.$data.keyChain = "";
    return undefined;
  }
  const handled = handleKeyboard.call(this, event);
  // The router listens on the window and would run the app's command as well.
  if (handled) event.stopPropagation();
  return handled;
};

EmacsHandler.bindKey("C-x C-s", () => {
  const save = getCommand("core.save");
  if (save && (save.when?.() ?? true)) dispatchCommand(save);
});

export { emacs };
