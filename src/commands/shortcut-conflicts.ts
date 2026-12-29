import type { Command, KeyBinding } from "@codemirror/view";
import { type Msg, msg, t, tr } from "~/i18n";
import { isMac, sameShortcut } from "~/lib/shortcuts";
import { chosenShortcut, commandCatalog, type CatalogEntry } from "./catalog";

export interface ShortcutConflicts {
  /** Why the keys cannot be used at all. */
  blocked: string | null;
  /** Commands that have the keys now and would lose them. */
  commands: CatalogEntry[];
  /** What else the keys do, in the editor and in the PDF preview. */
  notes: string[];
}

const TEXT_KEYS: [string, Msg][] = [
  ["Mod+C", msg("copy##what keys do")],
  ["Mod+X", msg("cut##what keys do")],
  ["Mod+V", msg("paste##what keys do")],
  ["Mod+A", msg("select all")],
  ["Mod+Z", msg("undo##what keys do")],
  ["Mod+Shift+Z", msg("redo##what keys do")],
  ...(isMac
    ? []
    : ([
        ["Mod+Y", msg("redo##what keys do")],
        ["Mod+Insert", msg("copy##what keys do")],
      ] as [string, Msg][])),
];

/** Keys the system keeps for itself. */
const SYSTEM_KEYS: [string, Msg][] = isMac
  ? [
      ["Mod+Q", msg("quit Typeward")],
      ["Mod+H", msg("hide Typeward")],
      ["Mod+Alt+H", msg("hide the other apps")],
      ["Mod+M", msg("minimize the window")],
      ["Mod+Shift+W", msg("close the window")],
      ["Mod+Ctrl+F", msg("switch to full screen")],
      ["Mod+Tab", msg("switch between apps")],
      ["Mod+Space", msg("open Spotlight")],
    ]
  : [
      ["Alt+F4", msg("close the window")],
      ["Alt+Tab", msg("switch between windows")],
      ["Alt+Space", msg("open the window menu")],
      ["Alt+Escape", msg("switch between windows")],
      ["Mod+Escape", msg("open the Start menu")],
      ["Mod+Alt+Delete", msg("open the security screen")],
    ];

/** Fixed keys of the PDF preview, while the keyboard focus is on it. */
const PDF_KEYS: [string, Msg][] = [
  ["Mod+F", msg("find text")],
  ["F3", msg("go to the next match")],
  ["Mod+G", msg("go to the next match")],
  ["Shift+F3", msg("go to the previous match")],
  ["Mod+Shift+G", msg("go to the previous match")],
  ["Alt+ArrowLeft", msg("go back##what keys do")],
];

const find = (table: [string, Msg][], shortcut: string): Msg | undefined =>
  table.find(([keys]) => sameShortcut(keys, shortcut))?.[1];

/** The keys a CodeMirror binding has on this system, written our way. */
function keysOf(binding: KeyBinding): string | undefined {
  const own = isMac
    ? binding.mac
    : /Linux/i.test(navigator.platform)
      ? binding.linux
      : binding.win;
  // A capital letter stands for the letter with Shift.
  return (own ?? binding.key)
    ?.replace(/-(?!$)/g, "+")
    .replace(/(^|\+)([A-Z])$/, "$1Shift+$2");
}

/**
 * What the source pane does with the keys, read from the keymaps it uses. It is
 * loaded when a shortcut is being chosen: these settings are open without an
 * editor.
 */
async function editorAction(shortcut: string): Promise<Msg | undefined> {
  const [c, s, a] = await Promise.all([
    import("@codemirror/commands"),
    import("@codemirror/search"),
    import("@codemirror/autocomplete"),
  ]);
  const names = new Map<Command | undefined, Msg>([
    [c.moveLineUp, msg("move the line up")],
    [c.moveLineDown, msg("move the line down")],
    [c.copyLineUp, msg("copy the line up")],
    [c.copyLineDown, msg("copy the line down")],
    [c.selectLine, msg("select the line")],
    [c.selectParentSyntax, msg("select the text around the cursor")],
    [c.indentLess, msg("indent less")],
    [c.indentMore, msg("indent more")],
    [c.indentSelection, msg("indent the selection")],
    [c.deleteLine, msg("delete the line")],
    [c.cursorMatchingBracket, msg("go to the matching bracket")],
    [c.toggleComment, msg("turn lines into comments")],
    [c.toggleBlockComment, msg("turn the selection into a comment")],
    [c.toggleTabFocusMode, msg("let Tab move the focus")],
    [c.deleteGroupBackward, msg("delete the word before the cursor")],
    [c.deleteGroupForward, msg("delete the word after the cursor")],
    [s.openSearchPanel, msg("find text")],
    [s.findNext, msg("go to the next match")],
    [s.findPrevious, msg("go to the previous match")],
    [s.gotoLine, msg("go to a line")],
    [s.selectNextOccurrence, msg("select the next occurrence")],
    [s.selectSelectionMatches, msg("select all occurrences")],
    [a.startCompletion, msg("open the completion list")],
  ]);
  const bindings = [
    ...c.defaultKeymap,
    ...c.historyKeymap,
    ...s.searchKeymap,
    ...a.completionKeymap,
  ];
  for (const binding of bindings) {
    const keys = keysOf(binding);
    if (!keys) continue;
    if (sameShortcut(keys, shortcut)) return names.get(binding.run) ?? msg("move the cursor or edit");
    if (binding.shift && sameShortcut(`Shift+${keys}`, shortcut)) {
      return names.get(binding.shift) ?? msg("extend the selection");
    }
  }
  return undefined;
}

/** What stands in the way of giving `entry` the keys `shortcut`. */
export async function shortcutConflicts(
  entry: CatalogEntry,
  shortcut: string,
): Promise<ShortcutConflicts> {
  const text = find(TEXT_KEYS, shortcut);
  const system = find(SYSTEM_KEYS, shortcut);
  if (text ?? system) {
    return {
      blocked: text
        ? t("These keys {action} in every text field, so a command cannot have them.", {
            action: tr(text),
          })
        : t("The system uses these keys to {action}, so a command cannot have them.", {
            action: tr(system!),
          }),
      commands: [],
      notes: [],
    };
  }

  const commands = commandCatalog().filter((other) => {
    const taken = chosenShortcut(other);
    return other.id !== entry.id && taken !== undefined && sameShortcut(taken, shortcut);
  });
  // A key that a command comes with, or has now, was taken from the editor before.
  const wasFree =
    commands.length === 0 && !(entry.shortcut && sameShortcut(entry.shortcut, shortcut));
  const editor = wasFree ? await editorAction(shortcut) : undefined;
  const pdf = find(PDF_KEYS, shortcut);
  return {
    blocked: null,
    commands,
    notes: [
      ...(editor
        ? [
            t("In the source, these keys {action} now. The command takes their place.", {
              action: tr(editor),
            }),
          ]
        : []),
      ...(pdf
        ? [t("While you are in the PDF preview, these keys {action} instead.", { action: tr(pdf) })]
        : []),
    ],
  };
}
