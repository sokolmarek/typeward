import { Check } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createSignal } from "solid-js";
import { Button } from "~/components/primitives/Button";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { handleRadiogroupKeydown } from "~/lib/radiogroup-nav";
import {
  activeCustomTheme,
  customThemesEnabled,
  setActiveCustomTheme,
  setCustomThemesEnabled,
} from "~/stores/ui-store";
import { customThemeWarnings, customThemes, reloadCustomThemes } from "~/themes/custom-themes";
import type { Theme } from "~/themes/theme-store";
import { Card, Row, ToggleRow } from "./panel-parts";
import { THEME_META } from "./theme-tiles";

/**
 * User-authored JSON themes from `<app_data>/themes/`. The card is the whole
 * authoring loop: create the sample, open the folder, edit, reload — the
 * active theme re-skins live without restarting.
 */
export const CustomThemesCard: Component = () => {
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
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
      setNote(`Sample written to ${path}`);
    });

  const missingActive = () =>
    customThemesEnabled() &&
    Boolean(activeCustomTheme()) &&
    !customThemes().some((t) => t.id === activeCustomTheme());

  // Unlike the other appearance radiogroups this one can have nothing checked
  // (custom themes are toggleable off) — the roving tabindex then falls back
  // to the first tile so the group stays reachable by Tab.
  const anyTileChecked = () =>
    customThemes().some((t) => t.id === activeCustomTheme());

  return (
    <Card
      title="Custom themes"
      subtitle="JSON theme files layered over a built-in base. Edit a file, hit Reload, and the app re-skins live. See the sample for the full token vocabulary."
    >
      <ToggleRow
        setting="custom-themes"
        hint="While a custom theme is active the built-in theme and accent pickers above are bypassed."
        checked={customThemesEnabled()}
        onChange={setCustomThemesEnabled}
      />
      <Show when={customThemesEnabled()}>
        <div class="border-t border-glass-stroke px-5 py-4" data-setting="custom-theme">
          <Show
            when={customThemes().length > 0}
            fallback={
              <div class="text-sm leading-relaxed text-fg-3">
                No theme files yet. Create the sample to get a working file you
                can copy and recolor. Each file needs a <span class="mono">name</span>,
                a <span class="mono">base</span> (daylight, lamplight, aurora, or
                paper), and a <span class="mono">tokens</span> map.
              </div>
            }
          >
            <div
              role="radiogroup"
              aria-label="Custom theme"
              onKeyDown={handleRadiogroupKeydown}
              class="grid grid-cols-4 gap-3"
            >
              <For each={customThemes()}>
                {(t, i) => {
                  const active = () => activeCustomTheme() === t.id;
                  const swatchBg = () => t.tokens["--color-bg-base"] ?? THEME_META[t.base as Theme]?.vibe ?? "#222";
                  const swatchAccent = () => t.tokens["--color-accent-1"] ?? "#888";
                  return (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active()}
                      tabindex={
                        active() || (!anyTileChecked() && i() === 0) ? 0 : -1
                      }
                      onClick={() => setActiveCustomTheme(active() ? null : t.id)}
                      class="lift relative overflow-hidden rounded-xl text-left"
                      style={{
                        height: "72px",
                        border: active() ? "none" : "1px solid var(--color-glass-stroke)",
                        "box-shadow": active()
                          ? "0 0 0 1.5px var(--color-accent-1)"
                          : undefined,
                        background: swatchBg(),
                      }}
                    >
                      <div class="absolute inset-x-2 bottom-2 flex items-center gap-1.5 rounded-md px-2 py-1"
                        style={{
                          background: "rgba(0,0,0,0.35)",
                          "backdrop-filter": "blur(4px)",
                          "-webkit-backdrop-filter": "blur(4px)",
                        }}
                      >
                        <span class="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: swatchAccent() }} />
                        <span class="truncate text-xs font-medium text-white">{t.name}</span>
                        <span class="mono ml-auto text-[10px] uppercase text-white/60">{t.base}</span>
                        <Show when={active()}>
                          <Check size={10} stroke-width={3} class="text-white" />
                        </Show>
                      </div>
                    </button>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show when={missingActive()}>
            <div class="mt-3 text-xs" style={{ color: "var(--color-warn)" }}>
              The previously active theme "{activeCustomTheme()}" wasn't found.
              Its file may have been renamed or removed. The base theme is shown
              until you pick another.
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
          hint="One .json per theme in the app's themes folder. The file name becomes the theme id."
        >
          <div class="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              disabled={busy()}
              onClick={() => void run(() => ipc.customThemesOpenDir())}
            >
              Open folder
            </Button>
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              disabled={busy()}
              onClick={() => void createSample()}
            >
              Create sample
            </Button>
            <Button
              variant="secondary"
              size="sm"
              class="h-8"
              disabled={busy()}
              onClick={() => void run(() => reloadCustomThemes())}
            >
              Reload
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
