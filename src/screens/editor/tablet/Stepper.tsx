import { Minus, Plus } from "lucide-solid";
import type { Component } from "solid-js";
import { t } from "~/i18n";

/** A value between a minus and a plus. */
export const Stepper: Component<{
  label: string;
  value: string;
  /** What the two buttons are called, where "smaller" and "larger" are the wrong words. */
  names?: [string, string];
  onStep: (direction: 1 | -1) => void;
  atMin?: boolean;
  atMax?: boolean;
}> = (props) => {
  const button =
    "flex h-11 w-11 items-center justify-center rounded-lg text-fg-1 active:bg-[var(--color-control-fill-hover)] disabled:opacity-[var(--ui-disabled-opacity)]";
  return (
    <div
      role="group"
      aria-label={props.label}
      class="flex flex-shrink-0 items-center rounded-xl bg-[var(--color-control-fill)] p-0.5"
    >
      <button
        type="button"
        aria-label={props.names?.[0] ?? t("{label}: smaller", { label: props.label })}
        disabled={props.atMin}
        onClick={() => props.onStep(-1)}
        class={button}
      >
        <Minus size={18} />
      </button>
      <span aria-live="polite" class="mono min-w-16 text-center text-base text-fg-1">
        {props.value}
      </span>
      <button
        type="button"
        aria-label={props.names?.[1] ?? t("{label}: larger", { label: props.label })}
        disabled={props.atMax}
        onClick={() => props.onStep(1)}
        class={button}
      >
        <Plus size={18} />
      </button>
    </div>
  );
};
