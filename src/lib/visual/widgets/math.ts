/**
 * KaTeX-rendered math widgets. Rendering goes through katex.render into a
 * cached template element (cloned per toDOM — no innerHTML anywhere), keyed
 * by (tex, displayMode) with a small LRU so scrolling and re-splicing never
 * re-run KaTeX for unchanged equations.
 *
 * Render errors do NOT fall back to raw TeX in the page (the no-reveal
 * policy): they render a warning chip whose tooltip carries the source, and
 * the popover remains the place to see and fix it.
 */

import katex from "katex";
import "katex/dist/katex.min.css";
import { WidgetType } from "@codemirror/view";

import { t } from "~/i18n";

const CACHE_MAX = 300;
const cache = new Map<string, HTMLElement | null>();

/** Rendered template for (tex, display) — null marks a failed render. */
function rendered(tex: string, display: boolean): HTMLElement | null {
  const key = `${display ? "D" : "I"}\0${tex}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    // LRU bump.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  let el: HTMLElement | null = document.createElement("span");
  try {
    katex.render(tex, el, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      // HTML-only output: the default MathML annotation embeds the raw TeX
      // in the DOM's textContent — the one thing this mode must never do.
      output: "html",
    });
  } catch {
    el = null;
  }
  cache.set(key, el);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return el;
}

function errorChip(label: string, title: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "cm-vis-chip cm-vis-math-chip cm-vis-math-error";
  chip.textContent = label;
  chip.title = title;
  return chip;
}

export class InlineMathWidget extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }

  override eq(other: InlineMathWidget): boolean {
    return other.tex === this.tex;
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-vis-math cm-vis-math-inline";
    const tpl = rendered(this.tex, false);
    if (tpl === null) {
      wrap.appendChild(errorChip(t("math error"), this.tex));
    } else {
      wrap.appendChild(tpl.cloneNode(true));
    }
    wrap.title = t("Click to edit");
    return wrap;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export class MathBlockWidget extends WidgetType {
  constructor(
    readonly tex: string,
    /** Badge label — "equation", "align", … */
    readonly label: string,
  ) {
    super();
  }

  override eq(other: MathBlockWidget): boolean {
    return other.tex === this.tex && other.label === this.label;
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-vis-math cm-vis-math-block";
    const badge = document.createElement("span");
    badge.className = "cm-vis-card-badge";
    badge.textContent = this.label;
    wrap.appendChild(badge);
    const body = document.createElement("div");
    body.className = "cm-vis-math-block-body";
    const tpl = rendered(this.tex, true);
    if (tpl === null) {
      body.appendChild(errorChip(t("{name} error", { name: this.label }), this.tex));
    } else {
      body.appendChild(tpl.cloneNode(true));
    }
    wrap.appendChild(body);
    wrap.title = t("Click to edit");
    return wrap;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/**
 * Strip math-env plumbing KaTeX can't parse standalone: alignment `&` stays
 * (KaTeX handles aligned via the aligned environment), so wrap multi-line
 * env bodies in `\begin{aligned}` when they carry alignment or line breaks.
 */
export function mathEnvToKatex(body: string, envName: string): string {
  const trimmed = body.trim();
  if (/^(align|aligned|eqnarray|gather|multline)/.test(envName)) {
    const inner = trimmed.replace(/\\label\{[^}]*\}/g, "");
    return `\\begin{aligned}${inner}\\end{aligned}`;
  }
  return trimmed.replace(/\\label\{[^}]*\}/g, "");
}
