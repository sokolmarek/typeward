import type { Component, JSX } from "solid-js";
import { Show } from "solid-js";

/** One line of a sheet: a button, or a label with controls at its end. */
export const SheetRow: Component<{
  icon?: Component<{ size?: number; class?: string }>;
  label: string;
  /** What it is set to, or how many there are. */
  value?: JSX.Element;
  onSelect?: () => void;
  disabled?: boolean;
}> = (props) => {
  const content = () => (
    <>
      <Show when={props.icon}>
        {(Icon) => {
          const I = Icon();
          return <I size={20} class="flex-shrink-0 text-fg-2" />;
        }}
      </Show>
      <span class="min-w-0 flex-1 truncate text-base text-fg-1">{props.label}</span>
      {props.value}
    </>
  );
  return (
    <Show
      when={props.onSelect}
      fallback={<div class="flex min-h-14 items-center gap-3 px-3">{content()}</div>}
    >
      <button
        type="button"
        disabled={props.disabled}
        onClick={() => props.onSelect?.()}
        class="flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left active:bg-[var(--color-control-fill-hover)] disabled:opacity-[var(--ui-disabled-opacity)]"
      >
        {content()}
      </button>
    </Show>
  );
};
