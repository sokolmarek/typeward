import type { Command, KeyBinding } from "@codemirror/view";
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

const TEXT_KEYS: [string, string][] = [
  ["Mod+C", "copy"],
  ["Mod+X", "cut"],
  ["Mod+V", "paste"],
  ["Mod+A", "select all"],
  ["Mod+Z", "undo"],
  ["Mod+Shift+Z", "redo"],
  ...(isMac
    ? []
    : ([
        ["Mod+Y", "redo"],
        ["Mod+Insert", "copy"],
      ] as [string, string][])),
];

/** Keys the system keeps for itself. */
const SYSTEM_KEYS: [string, string][] = isMac
  ? [
      ["Mod+Q", "quit Typeward"],
      ["Mod+H", "hide Typeward"],
      ["Mod+Alt+H", "hide the other apps"],
      ["Mod+M", "minimize the window"],
      ["Mod+Shift+W", "close the window"],
      ["Mod+Ctrl+F", "switch to full screen"],
      ["Mod+Tab", "switch between apps"],
      ["Mod+Space", "open Spotlight"],
    ]
  : [
      ["Alt+F4", "close the window"],
      ["Alt+Tab", "switch between windows"],
      ["Alt+Space", "open the window menu"],
      ["Alt+Escape", "switch between windows"],
      ["Mod+Escape", "open the Start menu"],
      ["Mod+Alt+Delete", "open the security screen"],
    ];

/** Fixed keys of the PDF preview, while the keyboard focus is on it. */
const PDF_KEYS: [string, string][] = [
  ["Mod+F", "find text"],
  ["F3", "go to the next match"],
  ["Mod+G", "go to the next match"],
  ["Shift+F3", "go to the previous match"],
  ["Mod+Shift+G", "go to the previous match"],
  ["Alt+ArrowLeft", "go back"],
];

const find = (table: [string, string][], shortcut: string): string | undefined =>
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
async function editorAction(shortcut: string): Promise<string | undefined> {
  const [c, s, a] = await Promise.all([
    import("@codemirror/commands"),
    import("@codemirror/search"),
    import("@codemirror/autocomplete"),
  ]);
  const names = new Map<Command | undefined, string>([
    [c.moveLineUp, "move the line up"],
    [c.moveLineDown, "move the line down"],
    [c.copyLineUp, "copy the line up"],
    [c.copyLineDown, "copy the line down"],
    [c.selectLine, "select the line"],
    [c.selectParentSyntax, "select the text around the cursor"],
    [c.indentLess, "indent less"],
    [c.indentMore, "indent more"],
    [c.indentSelection, "indent the selection"],
    [c.deleteLine, "delete the line"],
    [c.cursorMatchingBracket, "go to the matching bracket"],
    [c.toggleComment, "turn lines into comments"],
    [c.toggleBlockComment, "turn the selection into a comment"],
    [c.toggleTabFocusMode, "let Tab move the focus"],
    [c.deleteGroupBackward, "delete the word before the cursor"],
    [c.deleteGroupForward, "delete the word after the cursor"],
    [s.openSearchPanel, "find text"],
    [s.findNext, "go to the next match"],
    [s.findPrevious, "go to the previous match"],
    [s.gotoLine, "go to a line"],
    [s.selectNextOccurrence, "select the next occurrence"],
    [s.selectSelectionMatches, "select all occurrences"],
    [a.startCompletion, "open the completion list"],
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
    if (sameShortcut(keys, shortcut)) return names.get(binding.run) ?? "move the cursor or edit";
    if (binding.shift && sameShortcut(`Shift+${keys}`, shortcut)) {
      return names.get(binding.shift) ?? "extend the selection";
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
        ? `These keys ${text} in every text field, so a command cannot have them.`
        : `The system uses these keys to ${system}, so a command cannot have them.`,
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
        ? [`In the source, these keys ${editor} now. The command takes their place.`]
        : []),
      ...(pdf
        ? [`While you are in the PDF preview, these keys ${pdf} instead.`]
        : []),
    ],
  };
}
