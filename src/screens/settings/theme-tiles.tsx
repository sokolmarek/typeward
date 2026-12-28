import { Check } from "lucide-solid";
import type { Component, JSX } from "solid-js";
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

/**
 * One theme to pick: a picture of it with the name below. The name stands on the
 * card, because no single text color can be read on every picture.
 */
export const ThemeChoice: Component<{
  name: string;
  /** Small text after the name. */
  detail?: string;
  active: boolean;
  tabindex?: number;
  disabled?: boolean;
  onClick: () => void;
  children: JSX.Element;
}> = (props) => (
  <button
    type="button"
    role="radio"
    aria-checked={props.active}
    tabindex={props.tabindex ?? (props.active ? 0 : -1)}
    disabled={props.disabled}
    onClick={props.onClick}
    // No .lift: it brightens what is in it, and the pictures would look wrong.
    class="flex flex-col overflow-hidden rounded-xl bg-[var(--color-control-fill)] text-left enabled:hover:bg-[var(--color-control-fill-hover)]"
    style={{
      height: "104px",
      // Outside the box, so choosing a theme moves nothing.
      "box-shadow": props.active
        ? "0 0 0 2px var(--color-accent-1)"
        : "0 0 0 1px var(--color-glass-stroke-strong)",
    }}
  >
    <div class="relative w-full flex-1 overflow-hidden">{props.children}</div>
    <div class="flex w-full items-center gap-1.5 px-2.5 py-1.5">
      <span class="min-w-0 truncate text-sm font-medium text-fg-1">{props.name}</span>
      <Show when={props.detail}>
        <span class="min-w-0 truncate text-xs text-fg-3">{props.detail}</span>
      </Show>
      <Show when={props.active}>
        <span class="ml-auto flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full accent-grad">
          <Check size={10} stroke-width={3} />
        </span>
      </Show>
    </div>
  </button>
);

/** The two themes that System switches between, one half each. */
export const SystemArtwork: Component = () => (
  <>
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
  </>
);

/** A page with three lines on the background of the theme. */
export const ThemeArtwork: Component<{ meta: ThemeMeta }> = (props) => {
  const line = (alpha: number) => `rgb(${props.meta.dark ? "255 255 255" : "0 0 0"} / ${alpha})`;
  return (
    <>
      <div class="absolute inset-0" style={{ background: props.meta.vibe }} />
      <div
        class="absolute inset-2 flex flex-col gap-1 rounded-md p-2"
        style={{
          background: props.meta.dark ? "rgba(10,11,15,0.55)" : "rgba(255,255,255,0.92)",
        }}
      >
        <div class="h-1 rounded-full" style={{ width: "33%", background: line(0.45) }} />
        <div class="h-1 rounded-full" style={{ width: "66%", background: line(0.22) }} />
        <div class="h-1 rounded-full" style={{ width: "50%", background: line(0.22) }} />
      </div>
    </>
  );
};
