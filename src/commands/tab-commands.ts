import type { EditorCommand } from "~/adapters/types";
import { activeFile, openFiles } from "~/stores/editor-store";
import { requestTabAction } from "~/stores/ui-store";

// Tab management rides the adapter-command lifecycle: registered while this
// screen shows a project, so Mod+W can't fire on the Projects or
// Settings screens. The runs raise one-shot intents consumed by the shell's
// CenterPane, which owns the dirty-close confirm and the tab order. Ctrl is
// literal on purpose (tab cycling is Ctrl+Tab on macOS too, never ⌘Tab —
// that's the OS app switcher).
export const TAB_COMMANDS: EditorCommand[] = [
  {
    id: "editor.closeTab",
    title: "Close tab",
    shortcut: "Mod+W",
    group: "File",
    scope: "editor",
    when: () => activeFile() !== null,
    run: () => requestTabAction("close"),
  },
  {
    id: "editor.nextTab",
    title: "Next tab",
    shortcut: "Ctrl+Tab",
    group: "File",
    scope: "editor",
    when: () => openFiles().length > 1,
    run: () => requestTabAction("next"),
  },
  {
    id: "editor.prevTab",
    title: "Previous tab",
    shortcut: "Ctrl+Shift+Tab",
    group: "File",
    scope: "editor",
    when: () => openFiles().length > 1,
    run: () => requestTabAction("prev"),
  },
];
