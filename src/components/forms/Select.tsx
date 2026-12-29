import { Select as KSelect } from "@kobalte/core/select";
import { Check, ChevronDown } from "lucide-solid";
import type { JSX } from "solid-js";

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
}

/**
 * The root of a choice from a list, without a look of its own: put a
 * `KSelect.Label` in it, so the choice has a name, and a `SelectControl`.
 */
export function SelectRoot<T extends string | number>(props: {
  options: SelectOption<T>[];
  value: T;
  onChange: (value: T) => void;
  class?: string;
  "data-setting"?: string;
  children: JSX.Element;
}): JSX.Element {
  // A value from an older version, or one written by hand, may not be on offer.
  const chosen = () =>
    props.options.find((o) => o.value === props.value) ?? {
      value: props.value,
      label: String(props.value),
    };
  return (
    <KSelect
      options={props.options}
      optionValue="value"
      optionTextValue="label"
      value={chosen()}
      // It also reports that `value` changed because the options did.
      onChange={(option) => {
        if (option && option.value !== props.value) props.onChange(option.value);
      }}
      disallowEmptySelection
      placement="bottom-end"
      gutter={4}
      sameWidth
      class={props.class}
      data-setting={props["data-setting"]}
      itemComponent={(item) => (
        <KSelect.Item
          item={item.item}
          class="flex cursor-default items-center gap-2 rounded px-2.5 py-1.5 text-sm text-fg-1 outline-none pointer-coarse:min-h-11 data-[highlighted]:bg-[var(--color-control-fill-hover)]"
        >
          <KSelect.ItemLabel class="flex-1">{item.item.rawValue.label}</KSelect.ItemLabel>
          <KSelect.ItemIndicator>
            <Check size={10} stroke-width={3} style={{ color: "var(--color-accent-1)" }} />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      {props.children}
      <KSelect.Portal>
        <KSelect.Content
          class="glass z-[60] overflow-hidden rounded-md"
          style={{ background: "var(--color-popover-bg)" }}
        >
          <KSelect.Listbox class="scroll max-h-72 overflow-y-auto p-1 outline-none" />
        </KSelect.Content>
      </KSelect.Portal>
    </KSelect>
  );
}

/** The button that shows the choice and opens the list. */
export const SelectControl = (): JSX.Element => (
  <KSelect.Trigger class="glass-inset flex h-8 w-[180px] pointer-coarse:min-h-11 items-center gap-2 rounded-md px-2.5 text-left text-sm text-fg-1 hover:bg-[var(--color-control-fill)]">
    <KSelect.Value<SelectOption<string | number>> class="min-w-0 flex-1 truncate">
      {(state) => state.selectedOption().label}
    </KSelect.Value>
    <KSelect.Icon>
      <ChevronDown size={10} style={{ opacity: 0.5 }} />
    </KSelect.Icon>
  </KSelect.Trigger>
);
