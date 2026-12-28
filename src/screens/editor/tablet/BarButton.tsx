import type { Component, JSX } from "solid-js";
import { Show, splitProps } from "solid-js";
import { withShortcut } from "~/commands/registry";
import { hasKeyboard, softKeyboardOpen } from "~/stores/viewport-store";
import { type Panel, openPanel, togglePanel } from "./state";

type Props = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "type"> & {
  /** The accessible name. */
  label: string;
  /** A word below the icon, where icons alone would be a riddle. */
  word?: string;
  /** Opens or closes this. */
  opens?: Panel;
  on?: boolean;
  /** The command with the same effect, for its shortcut. */
  command?: string;
  /** As wide as its content instead of square. */
  wide?: boolean;
};

/** A button of the bar: 48 px, or 44 px above a keyboard. A tap on a disabled one
 *  goes to the bar, or the text would lose the focus and the keyboard close. */
export const BarButton: Component<Props> = (props) => {
  const [own, rest] = splitProps(props, [
    "label", "word", "opens", "on", "command", "wide", "class", "children", "onClick",
  ]);
  const lit = () => own.on ?? (own.opens !== undefined && openPanel() === own.opens);
  const size = () => {
    const height = softKeyboardOpen() ? "h-11" : "h-12";
    return own.wide || own.word ? `${height} min-w-12 px-2` : `${height} w-12`;
  };
  return (
    <button
      type="button"
      aria-label={own.label}
      aria-expanded={own.opens ? openPanel() === own.opens : undefined}
      aria-haspopup={own.opens ? "dialog" : undefined}
      data-opens={own.opens}
      title={hasKeyboard() ? withShortcut(own.label, ...(own.command ? [own.command] : [])) : undefined}
      onClick={own.opens ? () => togglePanel(own.opens!) : own.onClick}
      {...rest}
      class={`flex flex-shrink-0 flex-col items-center justify-center rounded-xl text-fg-1 transition active:bg-[var(--color-control-fill-hover)] disabled:pointer-events-none disabled:opacity-[var(--ui-disabled-opacity)] ${size()} ${
        lit() ? "bg-[var(--color-control-fill-hover)]" : ""
      } ${own.class ?? ""}`}
    >
      {own.children}
      <Show when={own.word}>
        <span class="mt-0.5 whitespace-nowrap text-xs leading-none text-fg-2">{own.word}</span>
      </Show>
    </button>
  );
};

export const BarDivider: Component = () => (
  <span class="mx-1 h-7 w-px flex-shrink-0 bg-[var(--color-glass-stroke)]" aria-hidden />
);
