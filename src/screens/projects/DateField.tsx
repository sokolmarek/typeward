import type { Component } from "solid-js";
import { Show, splitProps } from "solid-js";
import { TextField, type TextFieldProps } from "~/components/forms/TextField";
import { t } from "~/i18n";
import { DEADLINE_RANGE } from "~/lib/deadlines";
import { isTauriMobile } from "~/lib/platform";
import { isDarkTheme, theme } from "~/themes/theme-store";

/**
 * A field for a deadline. What an empty date field says on a tablet depends on
 * the version of the webview: nothing at all, or a pattern such as dd.mm.yyyy
 * that nobody types there. So the words of the browser are hidden while it is
 * empty, and ours stand in their place.
 */
export const DateField: Component<TextFieldProps & { value: string }> = (props) => {
  const [local, rest] = splitProps(props, ["class"]);
  const unset = () => isTauriMobile() && !props.value;
  return (
    <div class={`relative ${local.class ?? "w-44"}`}>
      <TextField
        {...rest}
        type="date"
        {...DEADLINE_RANGE}
        class="w-full min-w-0"
        // The browser draws the calendar and its button, in black unless it knows.
        style={{
          "color-scheme": isDarkTheme(theme()) ? "dark" : "light",
          color: unset() ? "transparent" : undefined,
        }}
      />
      <Show when={unset()}>
        <span
          aria-hidden="true"
          class={`pointer-events-none absolute left-2.5 flex pointer-coarse:h-11 items-center text-sm text-fg-2 ${
            props.size === "sm" ? "h-8" : "h-9"
          } ${props.hideLabel ? "top-0" : "bottom-0"}`}
        >
          {t("Pick a date")}
        </span>
      </Show>
    </div>
  );
};
