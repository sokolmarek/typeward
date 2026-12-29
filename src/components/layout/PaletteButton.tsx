import { Search } from "lucide-solid";
import type { Component } from "solid-js";
import { openPalette } from "~/commands/actions";
import { shortcutOf } from "~/commands/registry";
import { KbdHint } from "~/components/primitives/KbdHint";

/**
 * The way into the command palette that everybody sees: a search field in the
 * middle of a top bar. The palette is the only list of all commands, and a
 * tablet has no keyboard to open it with.
 */
export const PaletteButton: Component<{
  /** What it says it searches, which depends on the screen. */
  label: string;
  /** Its height and width, which depend on the bar. */
  class: string;
}> = (props) => (
  <button
    type="button"
    onClick={() => openPalette()}
    class={`lift glass-soft flex min-w-0 items-center gap-2.5 px-3 text-sm text-fg-3 hover:text-fg-2 ${props.class}`}
  >
    <Search class="ui-icon-menu flex-shrink-0" style={{ opacity: 0.6 }} />
    <span class="truncate">{props.label}</span>
    <span class="ml-auto flex flex-shrink-0">
      <KbdHint shortcut={shortcutOf("core.togglePalette")} />
    </span>
  </button>
);
