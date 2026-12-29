/**
 * Custom theme runtime. Rust validates and lists user JSON themes from
 * `<app_data>/themes/`; this module keeps them in a signal and, when one is
 * active, layers its tokens over the built-in base theme via an injected
 * `<style>` element keyed on `html[data-custom-theme]` (higher specificity
 * than the `[data-theme]` blocks, so every token the file sets wins while
 * everything else falls through to the base).
 */

import { createEffect, createRoot, createSignal } from "solid-js";

import * as ipc from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import { activeCustomTheme, customThemesEnabled } from "~/stores/ui-store";
import { type LowContrast, type Rgba, lowContrast, parseColor } from "~/themes/contrast";
import { THEMES, type Theme, setTheme } from "~/themes/theme-store";

const STYLE_EL_ID = "typeward-custom-theme";

const [customThemes, setCustomThemes] = createSignal<ipc.CustomTheme[]>([]);
const [customThemeWarnings, setCustomThemeWarnings] = createSignal<string[]>([]);
const [customThemesLoaded, setCustomThemesLoaded] = createSignal(false);

export async function reloadCustomThemes(): Promise<void> {
  try {
    const result = await ipc.customThemesList();
    setCustomThemes(result.themes);
    setCustomThemeWarnings(result.warnings);
  } catch {
    // Non-Tauri context (Vitest) or first boot before app_data exists.
    setCustomThemes([]);
    setCustomThemeWarnings([]);
  } finally {
    setCustomThemesLoaded(true);
  }
}

// Mirror of the Rust guards — Rust is the boundary, this just keeps a
// hand-crafted IPC response from becoming a style injection in dev tools.
function safeDecl(key: string, value: string): boolean {
  if (!/^--[a-z0-9-]{1,64}$/.test(key)) return false;
  if (value.length === 0 || value.length > 256) return false;
  for (const ch of value) {
    if (ch === ";" || ch === "{" || ch === "}" || ch === "<" || ch === ">" || ch === "\\") {
      return false;
    }
    if (ch.charCodeAt(0) < 0x20) return false;
  }
  return true;
}

function applyTheme(active: ipc.CustomTheme | null): void {
  const html = document.documentElement;
  let styleEl = document.getElementById(STYLE_EL_ID) as HTMLStyleElement | null;
  if (!active) {
    html.removeAttribute("data-custom-theme");
    styleEl?.remove();
    return;
  }
  // The base theme drives every token the file doesn't override, plus
  // downstream light/dark decisions (Markdown preview prose, boot splash).
  setTheme(active.base as Theme);
  const decls = Object.entries(active.tokens)
    .filter(([k, v]) => safeDecl(k, v))
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_EL_ID;
    document.head.appendChild(styleEl);
  }
  // Doubled attribute keeps specificity (0,2,1) above the compound
  // [data-theme][data-accent] light-theme accent variants in accents.css —
  // a custom theme's tokens must win over every built-in block.
  styleEl.textContent = `html[data-custom-theme="${active.id}"][data-custom-theme] {\n${decls}\n}`;
  html.setAttribute("data-custom-theme", active.id);
}

/**
 * What is hard to read in the theme the page has now. Asks the browser for the
 * colors, because a theme file may write them in any way CSS allows. A color it
 * cannot tell makes the answer worthless, so then there is none.
 */
export function measurePage(): LowContrast[] {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const colorOf = (token: string): Rgba => {
    probe.style.color = `var(${token})`;
    const color = parseColor(style.color);
    if (!color) throw new Error(`cannot read ${token}: ${style.color}`);
    const opacity = parseFloat(style.getPropertyValue(`${token}-op`));
    return Number.isNaN(opacity) ? color : [color[0], color[1], color[2], color[3] * opacity];
  };
  try {
    return lowContrast(colorOf);
  } catch (e) {
    recordError("custom-theme", "measuring the contrast failed", e);
    return [];
  } finally {
    probe.remove();
  }
}

/** Mounted once from App.tsx alongside the other init chains. */
export function initCustomThemes(): void {
  inBackground(reloadCustomThemes());
  createRoot(() => {
    createEffect(() => {
      if (!customThemesLoaded()) return;
      const id = activeCustomTheme();
      const active =
        customThemesEnabled() && id
          ? (customThemes().find((t) => t.id === id && THEMES.includes(t.base as Theme)) ?? null)
          : null;
      applyTheme(active);
    });
  });
}

export { customThemes, customThemeWarnings, customThemesLoaded };
