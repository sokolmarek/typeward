import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type LowContrast, type Rgba, contrast, lowContrast, parseColor } from "./contrast";
import { ACCENTS, THEMES } from "./theme-store";

const css = (name: string): string =>
  readFileSync(join(process.cwd(), "src/themes", name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Tokens = Map<string, string>;

/** The declarations of every rule whose selector is exactly one of these. */
const rules = (text: string, wanted: (selector: string) => boolean): [string, string][] =>
  [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(",").some((s) => wanted(s.trim())))
    .flatMap(([, , body]) =>
      [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m): [string, string] => [m[1], m[2]]),
    );

/** The tokens of a theme with an accent, in the order the browser applies them. */
function tokensOf(theme: string, accent: string): Tokens {
  const tokens: Tokens = new Map(rules(css("tokens.css"), (s) => s === "@theme" || s === ":root"));
  const add = (found: [string, string][]) => found.forEach(([k, v]) => tokens.set(k, v));
  if (theme !== "aurora") add(rules(css(`themes/${theme}.css`), (s) => s.startsWith("[data-theme")));
  add(rules(css("accents.css"), (s) => s === `[data-accent="${accent}"]`));
  add(rules(css("accents.css"), (s) => s === `[data-theme="${theme}"][data-accent="${accent}"]`));
  return tokens;
}

const NAMED: Record<string, Rgba> = { transparent: [0, 0, 0, 0], white: [1, 1, 1, 1] };

/** As much of CSS colors as the theme files use. */
function resolve(tokens: Tokens, value: string): Rgba {
  const text = value.trim();
  const named = NAMED[text] ?? parseColor(text);
  if (named) return named;
  const ref = /^var\((--[\w-]+)\)$/.exec(text)?.[1];
  if (ref) return resolve(tokens, tokens.get(ref) ?? `nothing for ${ref}`);
  const mix = /^color-mix\(in (?:srgb|oklab), (.+) (\d+)%, (\S+)\)$/.exec(text);
  if (!mix) throw new Error(`cannot read the color ${text}`);
  const [a, b] = [resolve(tokens, mix[1]), resolve(tokens, mix[3])];
  const share = Number(mix[2]) / 100;
  if (b[3] === 0) return [a[0], a[1], a[2], a[3] * share];
  // Not how oklab mixes, but close enough for a tint of white.
  const channel = (i: 0 | 1 | 2) => a[i] * share + b[i] * (1 - share);
  return [channel(0), channel(1), channel(2), 1];
}

const colorOf = (tokens: Tokens) => (token: string): Rgba => {
  const color = resolve(tokens, `var(${token})`);
  const opacity = tokens.get(`${token}-op`);
  return opacity ? [color[0], color[1], color[2], color[3] * Number(opacity)] : color;
};

const describeAll = (found: LowContrast[]): string[] =>
  found.map((f) => `${f.what} on ${f.where}: ${f.ratio.toFixed(2)}, needs ${f.needed}`);

describe("reading colors", () => {
  it("knows the notations of the theme files and of computed styles", () => {
    expect(parseColor("#fff")).toEqual([1, 1, 1, 1]);
    expect(parseColor("#00000080")?.[3]).toBeCloseTo(0.5, 2);
    expect(parseColor("rgb(255 0 0 / 0.5)")).toEqual([1, 0, 0, 0.5]);
    expect(parseColor("rgba(255, 0, 0, 0.5)")).toEqual([1, 0, 0, 0.5]);
    expect(parseColor("color(srgb 1 0 0 / 0.5)")).toEqual([1, 0, 0, 0.5]);
    const violet = parseColor("#8e61f6")!;
    for (const same of ["oklab(0.6116 0.0899 -0.1923)", "oklch(0.6116 0.2123 295.05)"]) {
      parseColor(same)!.forEach((c, i) => expect(c).toBeCloseTo(violet[i], 1));
    }
    expect(parseColor("inherit")).toBeNull();
  });

  it("measures as WCAG does", () => {
    const white = parseColor("#fff")!;
    expect(contrast(parseColor("#000")!, white)).toBeCloseTo(21, 5);
    expect(contrast(parseColor("#767676")!, white)).toBeCloseTo(4.54, 2);
    // Half of black over white is the gray in the middle.
    expect(contrast(parseColor("rgb(0 0 0 / 0.5)")!, white)).toBeCloseTo(3.98, 2);
  });
});

it("the sample of a custom theme is a good example", () => {
  const rust = readFileSync(join(process.cwd(), "src-tauri/src/themes.rs"), "utf8");
  const sample = JSON.parse(/SAMPLE_THEME_JSON: &str = r##"([\s\S]*?)"##/.exec(rust)![1]) as {
    base: string;
    tokens: Record<string, string>;
  };
  const tokens = tokensOf(sample.base, "violet-cyan");
  Object.entries(sample.tokens).forEach(([k, v]) => tokens.set(k, v));
  expect(describeAll(lowContrast(colorOf(tokens)))).toEqual([]);
});

describe.each(THEMES)("the %s theme", (theme) => {
  it.each(ACCENTS)("can be read with the accent %s", (accent) => {
    expect(describeAll(lowContrast(colorOf(tokensOf(theme, accent))))).toEqual([]);
  });
});
