import type { Component } from "solid-js";
import { For, Show, createEffect, createSignal } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { type Msg, rich, t, tr } from "~/i18n";
import { list, number } from "~/i18n/format";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { handleRadiogroupKeydown } from "~/lib/radiogroup-nav";
import {
  activeCustomTheme,
  customThemesEnabled,
  setActiveCustomTheme,
  setCustomThemesEnabled,
} from "~/stores/ui-store";
import {
  customThemeWarnings,
  customThemes,
  measurePage,
  reloadCustomThemes,
} from "~/themes/custom-themes";
import { THEMES, THEME_ROSTER, type Theme, accent } from "~/themes/theme-store";
import { Card, Row, ToggleRow } from "./panel-parts";
import { THEME_META, ThemeChoice } from "./theme-tiles";

/**
 * User-authored JSON themes from `<app_data>/themes/`. The card is the whole
 * authoring loop: create the sample, open the folder, edit, reload — the
 * active theme re-skins live without restarting.
 */
export const CustomThemesCard: Component = () => {
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setNote(describeIpcError(e));
    } finally {
      setBusy(false);
    }
  };

  const createSample = () =>
    run(async () => {
      const path = await ipc.customThemeWriteSample();
      await reloadCustomThemes();
      setNote(t("Sample written to {path}", { path }));
    });

  const missingActive = () =>
    customThemesEnabled() &&
    Boolean(activeCustomTheme()) &&
    !customThemes().some((t) => t.id === activeCustomTheme());

  // Said, never enforced: it is the user's own theme.
  const [hardToRead, setHardToRead] = createSignal<[what: Msg, ratio: number][]>([]);
  createEffect(() => {
    const current = customThemesEnabled()
      ? customThemes().find((t) => t.id === activeCustomTheme())
      : undefined;
    accent();
    if (!current) return setHardToRead([]);
    // The colors reach the page in an effect of their own.
    queueMicrotask(() => {
      const worst = new Map<Msg, number>();
      for (const { what, ratio } of measurePage()) {
        worst.set(what, Math.min(ratio, worst.get(what) ?? Infinity));
      }
      setHardToRead([...worst]);
    });
  });

  const tooLow = () =>
    hardToRead()
      .map(([what, ratio]) => {
        const digits = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
        return `${tr(what)} (${number(ratio, digits)}:1)`;
      })
      .join(", ");

  // Unlike the other appearance radiogroups this one can have nothing checked
  // (custom themes are toggleable off) — the roving tabindex then falls back
  // to the first tile so the group stays reachable by Tab.
  const anyTileChecked = () =>
    customThemes().some((t) => t.id === activeCustomTheme());

  return (
    <Card
      title={t("Custom themes")}
      subtitle={t("JSON theme files layered over a built-in base. Edit a file, hit Reload, and the app re-skins live. See the sample for the full token vocabulary.")}
    >
      <ToggleRow
        setting="custom-themes"
        hint={t("While a custom theme is active the built-in theme and accent pickers above are bypassed.")}
        checked={customThemesEnabled()}
        onChange={setCustomThemesEnabled}
      />
      <Show when={customThemesEnabled()}>
        <div class="border-t border-glass-stroke px-5 py-4" data-setting="custom-theme">
          <Show
            when={customThemes().length > 0}
            fallback={
              <div class="text-sm leading-relaxed text-fg-3">
                {rich(
                  "No theme files yet. Create the sample to get a working file you can copy and recolor. Each file needs a <a>name</a>, a <a>base</a> ({themes}), and a <a>tokens</a> map.",
                  { a: (text) => <span class="mono">{text}</span> },
                  { themes: list(THEMES, { type: "disjunction" }) },
                )}
              </div>
            }
          >
            <div
              role="radiogroup"
              aria-label={t("Custom theme")}
              onKeyDown={handleRadiogroupKeydown}
              class="grid grid-cols-4 gap-3"
            >
              <For each={customThemes()}>
                {(t, i) => {
                  const active = () => activeCustomTheme() === t.id;
                  const swatchBg = () => t.tokens["--color-bg-base"] ?? THEME_META[t.base as Theme]?.vibe ?? "#222";
                  const swatchAccent = () => t.tokens["--color-accent-1"] ?? "#888";
                  return (
                    <ThemeChoice
                      name={t.name}
                      detail={THEME_ROSTER[t.base as Theme]?.label ?? t.base}
                      active={active()}
                      tabindex={active() || (!anyTileChecked() && i() === 0) ? 0 : -1}
                      onClick={() => setActiveCustomTheme(active() ? null : t.id)}
                    >
                      <div class="absolute inset-0" style={{ background: swatchBg() }} />
                      <span
                        class="absolute bottom-2 left-2.5 h-3 w-3 rounded-full"
                        style={{ background: swatchAccent() }}
                      />
                    </ThemeChoice>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show when={missingActive()}>
            <div class="mt-3 text-xs" style={{ color: "var(--color-warn)" }}>
              {t(
                'The previously active theme "{theme}" wasn\'t found. Its file may have been renamed or removed. The base theme is shown until you pick another.',
                { theme: activeCustomTheme() ?? "" },
              )}
            </div>
          </Show>
          <Show when={hardToRead().length > 0}>
            {/* In the colors of the system: those of the theme may be the ones
                that cannot be read. */}
            <div
              role="status"
              class="mt-3 select-text rounded-md bg-[Canvas] [color-scheme:light_dark] px-3 py-2 text-xs leading-relaxed text-[CanvasText]"
            >
              {t(
                "Some of this theme is hard to see. Text needs a contrast of 4.5:1, and marks and switches 3:1. Too low: {places}.",
                { places: tooLow() },
              )}
            </div>
          </Show>
          <Show when={customThemeWarnings().length > 0}>
            <div class="mt-3 flex flex-col gap-1">
              <For each={customThemeWarnings()}>
                {(w) => (
                  <div class="select-text text-xs" style={{ color: "var(--color-warn)" }}>
                    {w}
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
        <Row
          setting="theme-files"
          hint={t("One .json per theme in the app's themes folder. The file name becomes the theme id.")}
        >
          <div class="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              onClick={() => inBackground(run(() => ipc.customThemesOpenDir()))}
            >
              {t("Open folder")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              onClick={() => inBackground(createSample())}
            >
              {t("Create sample")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              onClick={() => inBackground(run(() => reloadCustomThemes()))}
            >
              {t("Reload")}
            </Button>
          </div>
        </Row>
        <Show when={note()}>
          <div class="mono select-text border-t border-glass-stroke px-5 py-2.5 text-xs text-fg-3">
            {note()}
          </div>
        </Show>
      </Show>
    </Card>
  );
};
