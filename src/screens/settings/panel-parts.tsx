import { Switch as KSwitch } from "@kobalte/core/switch";
import { Check, ChevronDown } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createSignal } from "solid-js";
import { SwitchControl } from "~/components/forms/Switch";
import { installDismiss } from "~/lib/dismiss";
import { handleListboxKeydown, useListboxOpenFocus } from "~/lib/listbox-nav";

export const Card: Component<{
  title: string;
  subtitle?: string;
  action?: JSX.Element;
  children: JSX.Element;
}> = (props) => (
  <div class="glass overflow-hidden rounded-xl">
    <div class="flex items-start justify-between border-b border-glass-stroke px-5 py-4">
      <div>
        <div class="text-base font-semibold tracking-tight text-fg-1">
          {props.title}
        </div>
        <Show when={props.subtitle}>
          <div class="mt-0.5 text-sm leading-relaxed text-fg-2">
            {props.subtitle}
          </div>
        </Show>
      </div>
      {props.action}
    </div>
    <div>{props.children}</div>
  </div>
);

export const Row: Component<{
  label: string;
  hint?: string;
  children: JSX.Element;
}> = (props) => (
  <div class="flex items-center gap-4 border-t border-glass-stroke px-5 py-3.5 first:border-t-0">
    <div class="min-w-0 flex-1">
      <div class="text-base font-medium text-fg-1">{props.label}</div>
      <Show when={props.hint}>
        <div class="mt-0.5 text-xs leading-relaxed text-fg-3">{props.hint}</div>
      </Show>
    </div>
    <div class="flex-shrink-0">{props.children}</div>
  </div>
);

/** Row hosting a single Switch, rendered as one Kobalte switch root so the
 *  visible text IS the control's label (name + description for screen
 *  readers, and the block-level label makes the whole label line a click
 *  target). Same chrome as Row — keep the two visually in lockstep. */
export const ToggleRow: Component<{
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}> = (props) => (
  <KSwitch
    checked={props.checked}
    onChange={props.onChange}
    disabled={props.disabled}
    class="flex items-center gap-4 border-t border-glass-stroke px-5 py-3.5 first:border-t-0"
  >
    <KSwitch.Input class="peer sr-only" />
    <div class="min-w-0 flex-1">
      <KSwitch.Label class="block text-base font-medium text-fg-1">
        {props.label}
      </KSwitch.Label>
      <Show when={props.hint}>
        <KSwitch.Description class="mt-0.5 text-xs leading-relaxed text-fg-3">
          {props.hint}
        </KSwitch.Description>
      </Show>
    </div>
    <SwitchControl />
  </KSwitch>
);

export const SelectStub: Component<{
  value: string;
  options: Array<{ value: string | number; label: string }>;
  onChange: (v: string | number) => void;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  let rootRef: HTMLDivElement | undefined;
  installDismiss(() => rootRef, open, () => setOpen(false));
  useListboxOpenFocus(open, () => rootRef);
  return (
    <div class="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open()}
        class="glass-inset flex h-8 w-[180px] items-center gap-2 rounded-md px-2.5 text-sm text-fg-1 hover:bg-[var(--color-control-fill)]"
      >
        <span class="flex-1 text-left">{props.value}</span>
        <ChevronDown size={10} style={{ opacity: 0.5 }} />
      </button>
      <Show when={open()}>
        <div
          role="listbox"
          tabindex={-1}
          onKeyDown={(e) => handleListboxKeydown(e, rootRef, () => setOpen(false))}
          class="glass absolute right-0 z-20 mt-1 w-[180px] overflow-hidden rounded-md py-1"
          style={{ background: "var(--color-popover-bg)" }}
          onClick={(e) => e.stopPropagation()}
        >
          <For each={props.options}>
            {(o) => {
              const selected = () => o.label === props.value;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected()}
                  tabindex={-1}
                  onClick={() => {
                    props.onChange(o.value);
                    setOpen(false);
                  }}
                  class={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-fg-1 ${
                    selected()
                      ? "bg-[var(--color-control-fill-hover)]"
                      : "hover:bg-[var(--color-control-fill)]"
                  }`}
                >
                  <span class="flex-1">{o.label}</span>
                  <Show when={selected()}>
                    <Check
                      size={10}
                      stroke-width={3}
                      style={{ color: "var(--color-accent-1)" }}
                    />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
};
