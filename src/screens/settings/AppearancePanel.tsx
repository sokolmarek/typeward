import { Check } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createSignal } from "solid-js";
import { withShortcut } from "~/commands/registry";
import { languageOptions } from "~/components/forms/LanguagePicker";
import { type Msg, language, languageSetting, msg, setLanguage, t, tr } from "~/i18n";
import { languageOf } from "~/i18n/languages";
import { inBackground } from "~/lib/in-background";
import { scalesPage } from "~/lib/interface-size";
import { isTauriMobile } from "~/lib/platform";
import { handleRadiogroupKeydown } from "~/lib/radiogroup-nav";
import { layoutChoice, layoutIsOffered, setLayoutChoice } from "~/stores/layout-mode";
import { latchDensityChoice, setUiScale, uiScale } from "~/stores/settings-store";
import {
  type Density,
  DENSITIES,
  accentGradient,
  activeCustomTheme,
  ambientLights,
  animations,
  customThemesEnabled,
  density,
  glowEffects,
  setAccentGradient,
  setAmbientLights,
  setAnimations,
  setDensity,
  setGlowEffects,
} from "~/stores/ui-store";
import { customThemes } from "~/themes/custom-themes";
import {
  ACCENTS,
  type Accent,
  THEMES,
  THEME_ROSTER,
  type Theme,
  accent,
  setAccent,
  setTheme,
  theme,
  themeSetting,
} from "~/themes/theme-store";
import { InterfaceSizeStepper } from "../editor/tablet/InterfaceSizeStepper";
import { CustomThemesCard } from "./CustomThemesCard";
import { Card, Row, SelectRow, SliderRow, ToggleRow } from "./panel-parts";
import { SETTINGS } from "./settings-index";
import { SystemArtwork, THEME_META, ThemeArtwork, ThemeChoice } from "./theme-tiles";

// OS-level Reduce Motion forces data-motion="reduced" via motion.css
// regardless of the in-app toggle — surface that so the Animations switch
// doesn't read as broken. Guarded for jsdom.
const prefersReducedMotionQuery =
  typeof window !== "undefined" && "matchMedia" in window
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
const [osPrefersReducedMotion, setOsPrefersReducedMotion] = createSignal(
  prefersReducedMotionQuery?.matches ?? false,
);
prefersReducedMotionQuery?.addEventListener("change", (e) => {
  setOsPrefersReducedMotion(e.matches);
});

// Picker sections: plain "Basic" (System/Light/Dark) then the stylized "Styled"
// set. System is not a look of its own, so it stands first, with the plain ones.
const THEME_GROUPS: { label: Msg; themes: Theme[] }[] = [
  { label: msg("Basic"), themes: THEMES.filter((t) => THEME_ROSTER[t].category === "basic") },
  { label: msg("Styled"), themes: THEMES.filter((t) => THEME_ROSTER[t].category === "styled") },
];

interface AccentMeta {
  id: Accent;
  label: Msg;
}

// Preview swatch colors are read straight off the CSS tokens via a detached
// probe element, so they can never drift from the themes. The [data-theme] /
// [data-accent] rules set the vars on the probe directly: a theme alone
// resolves that theme's NATIVE accent (no data-accent), while accent probes
// also carry the active theme so the light-theme deepened palettes (compound
// [data-theme][data-accent] rules) resolve. Cached — theme CSS is static.
const _accentProbeCache = new Map<string, [string, string]>();
function probeAccentPair(
  attrs: Partial<Record<"data-theme" | "data-accent", string>>,
): [string, string] {
  const key = `${attrs["data-theme"] ?? ""}|${attrs["data-accent"] ?? ""}`;
  const hit = _accentProbeCache.get(key);
  if (hit) return hit;
  const el = document.createElement("span");
  el.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
  for (const [attr, value] of Object.entries(attrs)) {
    if (value) el.setAttribute(attr, value);
  }
  document.body.appendChild(el);
  const cs = getComputedStyle(el);
  const pair: [string, string] = [
    cs.getPropertyValue("--color-accent-1").trim(),
    cs.getPropertyValue("--color-accent-2").trim(),
  ];
  el.remove();
  if (pair[0]) _accentProbeCache.set(key, pair);
  return pair;
}
const themeNativeAccent = (t: Theme): [string, string] =>
  probeAccentPair({ "data-theme": t });
const accentPalette = (a: Accent): [string, string] =>
  probeAccentPair({ "data-theme": theme(), "data-accent": a });

const ACCENT_META: Record<Accent, AccentMeta> = {
  // "violet-cyan" is the stored id for "no data-accent" — the active theme's
  // native accent. Swatch colors for every entry are read from the CSS tokens
  // at render time (see probeAccentPair), so nothing here can drift.
  "violet-cyan": { id: "violet-cyan", label: msg("Theme default") },
  "amber-rose": { id: "amber-rose", label: msg("Ember") },
  "emerald-teal": { id: "emerald-teal", label: msg("Tide") },
  "indigo-pink": { id: "indigo-pink", label: msg("Orchid") },
};

// A custom theme only takes over once the switch is on AND a theme is
// picked — until then the built-in pickers keep working.
const customThemeActive = (): boolean =>
  customThemesEnabled() &&
  Boolean(activeCustomTheme()) &&
  customThemes().some((t) => t.id === activeCustomTheme());

// One line of live text inside the dimmed Theme/Accent cards so keyboard and
// AT users learn WHY the pickers are inert, not just that they look faded.
const CustomThemeOverrideNote: Component = () => (
  <div class="px-5 pt-4 text-xs leading-relaxed text-fg-3">
    {t("Managed by your custom theme. Turn it off in Custom themes below to change these.")}
  </div>
);

const DENSITY_NAMES: Record<Density, Msg> = {
  compact: msg("Compact"),
  cozy: msg("Cozy"),
  comfortable: msg("Comfortable"),
};

const scaleHint = () =>
  t("Scales text and controls together. From anywhere: {zoomIn}, {zoomOut}, and {reset}.", {
    zoomIn: withShortcut(t("Zoom in"), "core.zoomIn"),
    zoomOut: withShortcut(t("Zoom out"), "core.zoomOut"),
    reset: withShortcut(t("Reset zoom"), "core.zoomReset"),
  });

export const AppearancePanel: Component = () => {
  return (
    <div class="space-y-3">
      <Card title={t("Language##of the interface")}>
        <SelectRow
          setting="language"
          hint={
            languageOf(language()).draft
              ? t("No native speaker has read this translation yet. Where it reads badly, tell us.")
              : t("Of the menus and messages. The language of a document is set in its project.")
          }
          options={languageOptions()}
          value={languageSetting()}
          onChange={(value) => inBackground(setLanguage(value))}
        />
      </Card>
      <Show when={layoutIsOffered()}>
        <Card title={t("Layout")} subtitle={t("Only for this tablet. Other devices keep their own.")}>
          <SelectRow
            setting="layout"
            hint={
              layoutChoice() === "automatic"
                ? t("The tablet layout, with one bar at the bottom.")
                : t("You chose this layout. It does not change by itself.")
            }
            value={layoutChoice()}
            options={[
              { value: "automatic", label: t("Automatic") },
              { value: "tablet", label: t("Tablet") },
              { value: "desktop", label: t("Desktop") },
            ]}
            onChange={setLayoutChoice}
          />
        </Card>
      </Show>
      <Card
        setting="theme"
        subtitle={t("System matches your device: Daylight when it is light, Lamplight when it is dark.")}
      >
        <Show when={customThemeActive()}>
          <CustomThemeOverrideNote />
        </Show>
        <div
          role="radiogroup"
          aria-label={t("Theme")}
          onKeyDown={handleRadiogroupKeydown}
          class="space-y-4 p-5"
          style={
            customThemeActive()
              ? { opacity: "0.4", "pointer-events": "none" }
              : undefined
          }
        >
          <For each={THEME_GROUPS}>
            {(group) => (
              <div class="space-y-2">
                <div class="label-xs text-fg-3">{tr(group.label)}</div>
                <div class="grid grid-cols-4 gap-3">
                  <Show when={group.label === "Basic"}>
                    <ThemeChoice
                      name={t("System")}
                      active={themeSetting() === "system"}
                      disabled={customThemeActive()}
                      onClick={() => setTheme("system")}
                    >
                      <SystemArtwork />
                    </ThemeChoice>
                  </Show>
                  <For each={group.themes}>
                    {(t) => (
                      <ThemeChoice
                        name={THEME_ROSTER[t].label}
                        active={themeSetting() === t}
                        disabled={customThemeActive()}
                        onClick={() => setTheme(t)}
                      >
                        <ThemeArtwork meta={THEME_META[t]} />
                      </ThemeChoice>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
        </div>
      </Card>

      <Card
        setting="accent"
        subtitle={t("The signature gradient on buttons, active items, and highlights.")}
      >
        <Show when={customThemeActive()}>
          <CustomThemeOverrideNote />
        </Show>
        <div
          role="radiogroup"
          aria-label={t("Accent")}
          onKeyDown={handleRadiogroupKeydown}
          class="flex flex-wrap items-center gap-2 p-5"
          style={
            customThemeActive()
              ? { opacity: "0.4", "pointer-events": "none" }
              : undefined
          }
        >
          <For each={ACCENTS}>
            {(a) => {
              const meta = ACCENT_META[a];
              const active = () => accent() === a;
              const stops = (): [string, string] =>
                a === "violet-cyan" ? themeNativeAccent(theme()) : accentPalette(a);
              return (
                <button
                  type="button"
                  role="radio"
                  aria-checked={active()}
                  tabindex={active() ? 0 : -1}
                  disabled={customThemeActive()}
                  onClick={() => setAccent(a)}
                  class="lift flex items-center gap-2.5 rounded-lg bg-[var(--color-control-fill)] px-3 py-2 pointer-coarse:min-h-11"
                  style={{
                    "box-shadow": active()
                      ? "0 0 0 2px var(--color-accent-1)"
                      : "0 0 0 1px var(--color-glass-stroke-strong)",
                  }}
                >
                  <div
                    class="h-6 w-6 rounded-full"
                    style={{
                      background: `linear-gradient(135deg, ${stops()[0]}, ${stops()[1]})`,
                    }}
                  />
                  <span class="text-sm font-medium text-fg-1">
                    {tr(meta.label)}
                  </span>
                  <Show when={active()}>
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
        <ToggleRow
          setting="accent-gradient"
          hint={t("Blend both accent stops across buttons, active items, and highlights. Off uses the solid accent color.")}
          checked={accentGradient()}
          onChange={setAccentGradient}
        />
        <Show when={THEME_ROSTER[theme()].category === "styled"}>
          <ToggleRow
            setting="glow"
            hint={t("Soft accent glow behind primary buttons and card hovers.")}
            checked={glowEffects()}
            onChange={setGlowEffects}
          />
        </Show>
      </Card>

      {/* Theme files go into a folder that no other app on a tablet can reach. */}
      <Show when={!isTauriMobile()}>
        <CustomThemesCard />
      </Show>

      <Card title={t("Density & motion")}>
        <Row setting="density" hint={t("Affects padding and row heights across the app.")}>
          <div
            role="radiogroup"
            aria-label={t("UI density")}
            onKeyDown={handleRadiogroupKeydown}
            class="glass-inset flex items-center gap-1 rounded-md p-0.5"
          >
            <For each={DENSITIES}>
              {(d) => {
                const active = () => density() === d;
                return (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active()}
                    tabindex={active() ? 0 : -1}
                    onClick={() => {
                      setDensity(d as Density);
                      // An explicit pick (any value, incl. cozy) opts this
                      // device out of the coarse-pointer auto-default.
                      latchDensityChoice();
                    }}
                    class={`h-7 pointer-coarse:min-h-11 rounded px-3 text-xs ${
                      active()
                        ? "accent-grad font-semibold"
                        : "text-fg-2 hover:bg-[var(--color-control-fill)]"
                    }`}
                  >
                    {tr(DENSITY_NAMES[d])}
                  </button>
                );
              }}
            </For>
          </div>
        </Row>
        <Show
          when={scalesPage()}
          fallback={
            <SliderRow
              setting="ui-scale"
              value={uiScale()}
              onChange={setUiScale}
              min={90}
              max={150}
              step={5}
              unit={"\u00a0%"}
              hint={scaleHint()}
            />
          }
        >
          <Row setting="ui-scale" hint={scaleHint()}>
            <InterfaceSizeStepper label={SETTINGS["ui-scale"].label} />
          </Row>
        </Show>
        <ToggleRow
          setting="animations"
          hint={
            osPrefersReducedMotion()
              ? t("Your system's Reduce Motion setting is on, so animations stay off regardless of this toggle.")
              : t("Toggles transitions, easings, and ambient motion across the app.")
          }
          checked={animations()}
          onChange={setAnimations}
        />
        {/* The basic themes zero every blob opacity by design, so the toggle
            would be a silent no-op there — same gating as Glow. */}
        <Show when={THEME_ROSTER[theme()].category === "styled"}>
          <ToggleRow
            setting="ambient-lights"
            hint={t("Soft radial blobs behind the glass surfaces. Disable for a flat, distraction-free backdrop.")}
            checked={ambientLights()}
            onChange={setAmbientLights}
          />
        </Show>
      </Card>

    </div>
  );
};
