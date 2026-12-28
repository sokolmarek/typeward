/**
 * Whether the colors of a theme can be read where the app puts them. Most of
 * them are translucent, so a color says little on its own: the surfaces are
 * composited here the way the window does it, ambient lights included.
 */

import { type Msg, msg } from "~/i18n";

/** Red, green, blue and alpha, each from 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** The value of a token such as `--color-fg-1`. */
export type ColorOf = (token: string) => Rgba;

export interface LowContrast {
  /** What is hard to see, and on what. */
  what: Msg;
  where: string;
  ratio: number;
  needed: number;
}

/** Text a person has to read. */
const TEXT = 4.5;
/** Large text, and controls whose look says something. */
const GRAPHIC = 3;

/** From the notation a browser gives a color in that was mixed in oklab. */
function fromOklab(lightness: number, a: number, b: number): [number, number, number] {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channel = (linear: number) => {
    const c = Math.min(1, Math.max(0, linear));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  };
  return [
    channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413960473 * s),
    channel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** Reads `#rgb`, `#rrggbb(aa)`, `rgb(...)`, `color(srgb ...)`, `oklab(...)` and `oklch(...)`. */
export function parseColor(value: string): Rgba | null {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(text)?.[1];
  if (hex) {
    const digits = hex.length < 6 ? Array.from(hex, (d) => d + d) : (hex.match(/../g) ?? []);
    const [r, g, b, a = 1] = digits.map((d) => parseInt(d, 16) / 255);
    return [r, g, b, a];
  }
  const call = /^(rgba?|color|oklab|oklch)\(\s*(?:srgb\s+)?([^)]*)\)$/i.exec(text);
  if (!call) return null;
  const parts = call[2].split(/[\s,/]+/).filter(Boolean);
  const numbers = parts.map((p) => (p.endsWith("%") ? parseFloat(p) / 100 : Number(p)));
  if (numbers.length < 3 || numbers.some((n) => Number.isNaN(n))) return null;
  const alpha = numbers[3] ?? 1;
  const space = call[1].toLowerCase();
  if (space === "oklab") return [...fromOklab(numbers[0], numbers[1], numbers[2]), alpha];
  if (space === "oklch") {
    const hue = (numbers[2] * Math.PI) / 180;
    const [a, b] = [numbers[1] * Math.cos(hue), numbers[1] * Math.sin(hue)];
    return [...fromOklab(numbers[0], a, b), alpha];
  }
  const scale = space === "color" ? 1 : 255;
  const channel = (i: number) => (parts[i].endsWith("%") ? numbers[i] : numbers[i] / scale);
  return [channel(0), channel(1), channel(2), alpha];
}

const over = (top: Rgba, below: Rgba): Rgba => {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + below[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
};

const fade = (color: Rgba, alpha: number): Rgba => [
  color[0],
  color[1],
  color[2],
  color[3] * alpha,
];

const luminance = ([r, g, b]: Rgba): number => {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};

/** The WCAG contrast ratio of a color, which may be translucent, on an opaque one. */
export function contrast(color: Rgba, on: Rgba): number {
  const [a, b] = [luminance(over(color, on)), luminance(on)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The strongest point of an ambient light, see `.blob-1` in utilities.css. */
const LIGHT_AT_CENTER = 0.85;

/** Each surface as the layers on the page, from the bottom up. */
const SURFACES: Record<string, readonly string[]> = {
  "the page": [],
  "a panel": ["--color-glass-fill"],
  "a group in a panel": ["--color-glass-fill", "--color-glass-soft-fill"],
  "a button": ["--color-glass-fill", "--color-control-fill"],
  "a button under the pointer": ["--color-glass-fill", "--color-control-fill-hover"],
  "an input": ["--color-glass-fill", "--color-glass-inset-fill"],
  "a selected row": ["--color-glass-fill", "--color-selection-bg"],
  "the preview": ["--color-glass-fill", "--color-overlay-dim"],
  "the top bar": ["--color-topbar-bg"],
  "a card": ["--color-card-bg"],
  "a menu": ["--color-popover-bg"],
  "a menu item under the pointer": ["--color-popover-bg", "--color-control-fill-hover"],
};

const ALL = Object.keys(SURFACES);
const PANELS = ["a panel", "a card", "a menu"];
const EDITOR = ["a panel", "a button"];
const MESSAGES = [...PANELS, "a group in a panel", "a button"];

/** What is drawn, in which token, on which surfaces, and how clear it has to be. */
const RULES: readonly {
  what: Msg;
  token: string;
  on: readonly string[];
  needed: number;
}[] = [
  { what: msg("Text"), token: "--color-fg-1", on: ALL, needed: TEXT },
  { what: msg("Secondary text"), token: "--color-fg-2", on: ALL, needed: TEXT },
  { what: msg("Hints and labels"), token: "--color-fg-3", on: ALL, needed: TEXT },
  { what: msg("Faint marks"), token: "--color-fg-4", on: PANELS, needed: GRAPHIC },
  { what: msg("Links"), token: "--color-accent-1", on: PANELS, needed: TEXT },
  { what: msg("Emphasis"), token: "--accent-text-1", on: ["the page", "a panel"], needed: GRAPHIC },
  { what: msg("Emphasis"), token: "--accent-text-2", on: ["the page", "a panel"], needed: GRAPHIC },
  { what: msg("Success messages"), token: "--color-ok", on: MESSAGES, needed: TEXT },
  { what: msg("Warnings"), token: "--color-warn", on: MESSAGES, needed: TEXT },
  { what: msg("Errors"), token: "--color-err", on: MESSAGES, needed: TEXT },
  { what: msg("Grammar marks"), token: "--color-info", on: EDITOR, needed: GRAPHIC },
  { what: msg("The LaTeX label"), token: "--format-latex", on: PANELS, needed: TEXT },
  { what: msg("The Typst label"), token: "--format-typst", on: PANELS, needed: TEXT },
  { what: msg("Commands in the editor"), token: "--syntax-cmd", on: EDITOR, needed: TEXT },
  { what: msg("Environments in the editor"), token: "--syntax-env", on: EDITOR, needed: TEXT },
  { what: msg("Math in the editor"), token: "--syntax-math", on: EDITOR, needed: TEXT },
  { what: msg("Comments in the editor"), token: "--syntax-comment", on: EDITOR, needed: TEXT },
  { what: msg("Brackets in the editor"), token: "--syntax-bracket", on: EDITOR, needed: TEXT },
  { what: msg("Options in the editor"), token: "--syntax-attr", on: EDITOR, needed: TEXT },
  { what: msg("The keyboard focus"), token: "--color-focus-ring", on: ALL, needed: GRAPHIC },
  { what: msg("A switch that is off"), token: "--color-control-track-off", on: PANELS, needed: GRAPHIC },
  { what: msg("A switch that is on"), token: "--color-accent-1", on: PANELS, needed: GRAPHIC },
  { what: msg("Scrollbars"), token: "--color-scroll-thumb", on: PANELS, needed: GRAPHIC },
];

/** Badges and notices write a color on a tint of itself, at most this strong. */
const TINTED: readonly { what: Msg; token: string; tint: number }[] = [
  { what: msg("Success messages"), token: "--color-ok", tint: 0.14 },
  { what: msg("Warnings"), token: "--color-warn", tint: 0.14 },
  { what: msg("Errors"), token: "--color-err", tint: 0.18 },
];

/** Everything in a theme that is harder to see than it should be. */
export function lowContrast(color: ColorOf): LowContrast[] {
  const found: LowContrast[] = [];
  const check = (what: Msg, where: string, ratio: number, needed: number) => {
    // Rounded, as everybody reports it: 4.496 is not a finding.
    if (Math.round(ratio * 100) / 100 < needed) found.push({ what, where, ratio, needed });
  };
  const base = color("--color-bg-base");
  // The blob opacities are plain numbers, which `color` cannot give, so the
  // lights come as colors that have them already.
  const pages = [
    base,
    ...[1, 2, 3, 4].map((n) => over(fade(color(`--blob-${n}`), LIGHT_AT_CENTER), base)),
  ];
  const surface = (name: string): Rgba[] =>
    pages.map((page) => SURFACES[name].reduce((below, token) => over(color(token), below), page));

  for (const { what, token, on, needed } of RULES) {
    for (const where of on) {
      const ratios = surface(where).map((below) => contrast(color(token), below));
      check(what, where, Math.min(...ratios), needed);
    }
  }
  const panel = surface("a panel");
  for (const accent of ["--color-accent-1", "--color-accent-2"]) {
    check(msg("The label of a main button"), "the accent color",
      contrast(color("--color-accent-fg"), color(accent)), TEXT);
  }
  check(msg("The knob of a switch"), "a switch that is off",
    Math.min(...panel.map((below) =>
      contrast(color("--color-control-thumb"), over(color("--color-control-track-off"), below)))),
    GRAPHIC);
  check(msg("The label of a delete button"), "its red",
    contrast([1, 1, 1, 1], color("--color-danger-fill")), TEXT);
  const underTint = [...PANELS, "the top bar"].flatMap(surface);
  for (const { what, token, tint } of TINTED) {
    const ratios = underTint.map((below) =>
      contrast(color(token), over(fade(color(token), tint), below)));
    check(what, "their own tint", Math.min(...ratios), TEXT);
  }
  check(msg("Selected text"), "the selection",
    Math.min(...panel.map((below) =>
      contrast(color("--color-fg-1"), over(color("--color-text-selection"), below)))), TEXT);
  return found;
}
