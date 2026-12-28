import { Check } from "lucide-solid";
import type { Component } from "solid-js";
import { Show } from "solid-js";
import { THEMES, THEME_ROSTER, type Theme } from "~/themes/theme-store";

export interface ThemeMeta {
  id: Theme;
  name: string;
  vibe: string;
  dark: boolean;
}

// Preview swatch backgrounds only. `name` and `dark` derive from THEME_ROSTER
// (theme-store) so the light/dark truth and labels have a single source.
const THEME_VIBE: Record<Theme, string> = {
  light: "#FFFFFF",
  dark: "#1E1E1E",
  daylight:
    "radial-gradient(circle at 75% 20%, #F0E7CF, transparent 60%), radial-gradient(circle at 25% 80%, #ECDFC2, transparent 60%), #F8F4EA",
  lamplight:
    "radial-gradient(circle at 75% 15%, #C2691E, transparent 55%), radial-gradient(circle at 60% 45%, rgba(232,163,77,0.45), transparent 60%), #0D0C0A",
  aurora:
    "radial-gradient(circle at 20% 30%, #4C1D95, transparent 60%), radial-gradient(circle at 80% 70%, #155E75, transparent 60%), #0A0B0F",
  paper: "#FAF9F6",
};

export const THEME_META: Record<Theme, ThemeMeta> = Object.fromEntries(
  THEMES.map((t) => [
    t,
    {
      id: t,
      name: THEME_ROSTER[t].label,
      vibe: THEME_VIBE[t],
      dark: THEME_ROSTER[t].dark,
    },
  ]),
) as Record<Theme, ThemeMeta>;

/** The "follow the OS" option — a diagonal split previewing both themes it
 * resolves to (Daylight when the OS is light, Lamplight when dark). Same
 * chrome as ThemeTile; the label styling uses the dark half's treatment
 * because the bottom edge sits mostly on the Lamplight triangle. */
export const SystemThemeTile: Component<{
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    role="radio"
    aria-checked={props.active}
    tabindex={props.active ? 0 : -1}
    disabled={props.disabled}
    onClick={props.onClick}
    class={"lift relative overflow-hidden rounded-xl"}
    style={{
      height: "104px",
      border: props.active ? "none" : "1px solid var(--color-glass-stroke)",
      "box-shadow": props.active
        ? "0 0 0 1.5px var(--color-accent-1), 0 6px 18px color-mix(in srgb, var(--color-accent-1) 22%, transparent)"
        : undefined,
    }}
  >
    <div
      class="absolute inset-0"
      style={{
        background: THEME_VIBE.daylight,
        "clip-path": "polygon(0 0, 100% 0, 0 100%)",
      }}
    />
    <div
      class="absolute inset-0"
      style={{
        background: THEME_VIBE.lamplight,
        "clip-path": "polygon(100% 0, 100% 100%, 0 100%)",
      }}
    />
    <div class="absolute bottom-1.5 left-2 right-2 flex items-center justify-between">
      <span
        class="text-xs font-semibold"
        style={{ color: "#E6E8EC", "text-shadow": "0 1px 2px rgba(0,0,0,0.6)" }}
      >
        System
      </span>
      <Show when={props.active}>
        <div class="flex h-4 w-4 items-center justify-center rounded-full accent-grad">
          <Check size={10} stroke-width={3} />
        </div>
      </Show>
    </div>
  </button>
);

export const ThemeTile: Component<{
  meta: ThemeMeta;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    role="radio"
    aria-checked={props.active}
    tabindex={props.active ? 0 : -1}
    disabled={props.disabled}
    onClick={props.onClick}
    class={"lift relative overflow-hidden rounded-xl"}
    style={{
      height: "104px",
      border: props.active ? "none" : "1px solid var(--color-glass-stroke)",
      "box-shadow": props.active
        ? "0 0 0 1.5px var(--color-accent-1), 0 6px 18px color-mix(in srgb, var(--color-accent-1) 22%, transparent)"
        : undefined,
    }}
  >
    <div class="absolute inset-0" style={{ background: props.meta.vibe }} />
    <div
      class="absolute inset-2 flex flex-col gap-1 rounded-md p-2"
      style={{
        background: props.meta.dark ? "rgba(10,11,15,0.55)" : "rgba(255,255,255,0.92)",
        "backdrop-filter": "blur(6px)",
        "-webkit-backdrop-filter": "blur(6px)",
      }}
    >
      <div
        class="h-1 rounded-full"
        style={{
          width: "33%",
          background: props.meta.dark ? "rgba(255,255,255,0.5)" : "rgba(0,0,0,0.4)",
        }}
      />
      <div
        class="h-1 rounded-full"
        style={{
          width: "66%",
          background: props.meta.dark ? "rgba(255,255,255,0.25)" : "rgba(0,0,0,0.2)",
        }}
      />
      <div
        class="h-1 rounded-full"
        style={{
          width: "50%",
          background: props.meta.dark ? "rgba(255,255,255,0.25)" : "rgba(0,0,0,0.2)",
        }}
      />
    </div>
    <div class="absolute bottom-1.5 left-2 right-2 flex items-center justify-between">
      <span
        class="text-xs font-semibold"
        style={{
          color: props.meta.dark ? "#E6E8EC" : "#1F2937",
          "text-shadow": props.meta.dark ? "0 1px 2px rgba(0,0,0,0.6)" : "none",
        }}
      >
        {props.meta.name}
      </span>
      <Show when={props.active}>
        <div class="flex h-4 w-4 items-center justify-center rounded-full accent-grad">
          <Check size={10} stroke-width={3} />
        </div>
      </Show>
    </div>
  </button>
);
