import katex from "katex";
import "katex/dist/katex.min.css";
import type { Macros } from "./project-macros";

/** Commands that LaTeX has and KaTeX does not. */
const SHIMS: Macros = { "\\ensuremath": "#1", "\\xspace": "" };

/** `tex` as a reader sees it, or null when it cannot be shown. */
export function renderMath(tex: string, display: boolean, macros: Macros): HTMLElement | null {
  const el = document.createElement("div");
  try {
    katex.render(tex, el, {
      displayMode: display,
      // A copy, since definitions in the formula are added to it.
      macros: { ...SHIMS, ...macros },
      strict: "ignore",
      throwOnError: true,
      trust: false,
    });
  } catch {
    return null;
  }
  return el;
}
