import type { Component } from "solid-js";
import { Show, splitProps } from "solid-js";
import { TextField, type TextFieldProps } from "~/components/forms/TextField";
import { DEADLINE_RANGE } from "~/lib/deadlines";
import { isTauriMobile } from "~/lib/platform";
import { isDarkTheme, theme } from "~/themes/theme-store";

/**
 * A field for a deadline. On a tablet an empty date field has no content at all:
 * it shrinks to its arrow, and nothing says what it is for.
 */
export const DateField: Component<TextFieldProps & { value: string }> = (props) => {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <div class={`relative ${local.class ?? "w-44"}`}>
      <TextField
        {...rest}
        type="date"
        {...DEADLINE_RANGE}
        class="w-full min-w-0"
        // The browser draws the calendar and its button, in black unless it knows.
        style={{ "color-scheme": isDarkTheme(theme()) ? "dark" : "light" }}
      />
      <Show when={isTauriMobile() && !props.value}>
        <span
          aria-hidden="true"
          class={`pointer-events-none absolute left-2.5 flex items-center text-sm text-fg-2 ${
            props.size === "sm" ? "h-8" : "h-9"
          } ${props.hideLabel ? "top-0" : "bottom-0"}`}
        >
          Pick a date
        </span>
      </Show>
    </div>
  );
};
