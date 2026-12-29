import { Select as KSelect } from "@kobalte/core/select";
import { Switch as KSwitch } from "@kobalte/core/switch";
import type { Component, JSX } from "solid-js";
import { Show } from "solid-js";
import { SelectControl, type SelectOption, SelectRoot } from "~/components/forms/Select";
import { Slider } from "~/components/forms/Slider";
import { SwitchControl } from "~/components/forms/Switch";
import { SETTINGS, type SettingId } from "./settings-index";

/**
 * A card, with a title of its own or that of the one setting it is about. The
 * rows below take a setting too: its label, and the mark the search jumps to.
 */
export const Card: Component<
  ({ title: string; setting?: undefined } | { setting: SettingId; title?: undefined }) & {
    subtitle?: string;
    action?: JSX.Element;
    children: JSX.Element;
  }
> = (props) => (
  <section class="glass overflow-hidden rounded-xl" data-setting={props.setting}>
    <div class="flex items-start justify-between gap-4 border-b border-glass-stroke px-5 py-4">
      <div>
        <h2 class="text-base font-semibold tracking-tight text-fg-1">
          {props.setting ? SETTINGS[props.setting].label : props.title}
        </h2>
        <Show when={props.subtitle}>
          <div class="mt-0.5 text-sm leading-relaxed text-fg-2">
            {props.subtitle}
          </div>
        </Show>
      </div>
      {props.action}
    </div>
    <div>{props.children}</div>
  </section>
);

const ROW = "flex items-center gap-4 border-t border-glass-stroke px-5 py-3.5 first:border-t-0";
const LABEL = "block text-base font-medium text-fg-1";
const HINT = "mt-0.5 text-xs leading-relaxed text-fg-3";

/** A row of a list inside a card, which is not a setting by itself. */
export const ListRow: Component<{
  label: string;
  hint?: JSX.Element;
  /** Marks the row of a command for the search. */
  command?: string;
  setting?: SettingId;
  children?: JSX.Element;
}> = (props) => (
  <div class={ROW} data-setting={props.setting} data-command={props.command}>
    <div class="min-w-0 flex-1">
      <div class={LABEL}>{props.label}</div>
      <Show when={props.hint}>
        <div class={HINT}>{props.hint}</div>
      </Show>
    </div>
    <div class="flex-shrink-0">{props.children}</div>
  </div>
);

export const Row: Component<{
  setting: SettingId;
  hint?: JSX.Element;
  children: JSX.Element;
}> = (props) => (
  <ListRow setting={props.setting} label={SETTINGS[props.setting].label} hint={props.hint}>
    {props.children}
  </ListRow>
);

/** Row with a switch, rendered as one Kobalte switch root so the visible text
 *  IS the control's label (name and description for screen readers, and the
 *  block-level label makes the whole label line a click target). */
export const ToggleRow: Component<{
  setting: SettingId;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}> = (props) => (
  <KSwitch
    checked={props.checked}
    onChange={props.onChange}
    // Holds the hidden input, which the browser scrolls to when it has the focus.
    class={`relative ${ROW}`}
    data-setting={props.setting}
  >
    <KSwitch.Input class="peer sr-only" />
    <div class="min-w-0 flex-1">
      <KSwitch.Label class={LABEL}>{SETTINGS[props.setting].label}</KSwitch.Label>
      <Show when={props.hint}>
        <KSwitch.Description class={HINT}>{props.hint}</KSwitch.Description>
      </Show>
    </div>
    <SwitchControl />
  </KSwitch>
);

/** Row with a choice from a list. */
export function SelectRow<T extends string | number>(props: {
  setting: SettingId;
  hint?: string;
  options: SelectOption<T>[];
  value: T;
  onChange: (value: T) => void;
}): JSX.Element {
  return (
    <SelectRoot
      options={props.options}
      value={props.value}
      onChange={props.onChange}
      class={ROW}
      data-setting={props.setting}
    >
      <div class="min-w-0 flex-1">
        <KSelect.Label class={LABEL}>{SETTINGS[props.setting].label}</KSelect.Label>
        <Show when={props.hint}>
          <KSelect.Description class={HINT}>{props.hint}</KSelect.Description>
        </Show>
      </div>
      <SelectControl />
    </SelectRoot>
  );
}

/** Row with a slider under its label. */
export const SliderRow: Component<{
  setting: SettingId;
  hint?: JSX.Element;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step: number;
  unit?: string;
}> = (props) => (
  <div
    class="border-t border-glass-stroke px-5 py-4 first:border-t-0"
    data-setting={props.setting}
  >
    <Slider
      label={SETTINGS[props.setting].label}
      value={props.value}
      onChange={props.onChange}
      min={props.min}
      max={props.max}
      step={props.step}
      unit={props.unit}
    />
    <Show when={props.hint}>
      <div class="mt-1.5 text-xs leading-relaxed text-fg-3">{props.hint}</div>
    </Show>
  </div>
);
