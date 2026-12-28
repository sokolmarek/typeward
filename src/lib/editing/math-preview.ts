import {
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import {
  EditorView,
  hoverTooltip,
  keymap,
  showTooltip,
  ViewPlugin,
  type Tooltip,
  type ViewUpdate,
} from "@codemirror/view";
import { recordError } from "~/lib/telemetry";
import { findMathClose, MAX_MATH_SPAN } from "~/lib/visual/parse/scan-inline";
import { macrosIn, projectMacros } from "./project-macros";
import { inVerbatim, latexStructure } from "./structure";

/**
 * Shows the formula at the cursor or under the pointer as it will be typeset.
 * What cannot be shown, because it is half typed or uses a package, is left
 * alone: there is no error to read.
 */

interface MathSpan {
  from: number;
  to: number;
  tex: string;
  display: boolean;
}

/** Whatever can open math, or hide what looks like it. */
const OPENER_RE =
  /%[^\n]*|\\verb\*?([^a-zA-Z\s*])[^\n]*?\1|\\begin\{([a-zA-Z]+\*?)\}|\$\$?|\\[^]/g;
const MATH_ENV_RE =
  /^(?:equation|align|alignat|flalign|gather|multline|eqnarray|IEEEeqnarray|dmath|displaymath|math)\*?$/;

/** The part of the document around `pos` that math at `pos` can be in. */
function paragraphAt(doc: Text, pos: number): { from: number; to: number } {
  const blank = (n: number): boolean => !/\S/.test(doc.line(n).text);
  let first = doc.lineAt(pos).number;
  let last = first;
  while (first > 1 && !blank(first - 1) && pos - doc.line(first - 1).from < MAX_MATH_SPAN) first--;
  while (last < doc.lines && !blank(last + 1) && doc.line(last + 1).to - pos < MAX_MATH_SPAN) {
    last++;
  }
  return { from: doc.line(first).from, to: doc.line(last).to };
}

/** Math in the source, with its delimiters and without them. */
export interface MathRange {
  from: number;
  to: number;
  bodyFrom: number;
  bodyTo: number;
}

/** The LaTeX math that `pos` is in or next to, and what opens it. */
export function mathRangeAt(
  doc: Text,
  pos: number,
): (MathRange & { opener: string; env?: string }) | null {
  const { from: start, to: end } = paragraphAt(doc, pos);
  const text = doc.sliceString(start, end);
  const at = pos - start;
  OPENER_RE.lastIndex = 0;
  for (let m = OPENER_RE.exec(text); m && m.index <= at; m = OPENER_RE.exec(text)) {
    const [opener, , env] = m;
    let closer: string;
    if (opener === "\\(") closer = "\\)";
    else if (opener === "\\[") closer = "\\]";
    else if (opener[0] === "$") closer = opener;
    else if (env && MATH_ENV_RE.test(env)) closer = `\\end{${env}}`;
    else continue;

    const inside = m.index + opener.length;
    const to = findMathClose(text, inside, closer);
    if (to < 0) continue;
    OPENER_RE.lastIndex = to;
    if (to < at) continue;
    return {
      from: start + m.index,
      to: start + to,
      bodyFrom: start + inside,
      bodyTo: start + to - closer.length,
      opener,
      env,
    };
  }
  return null;
}

export function mathAt(state: EditorState, pos: number): MathSpan | null {
  const math = mathRangeAt(state.doc, pos);
  if (!math || inVerbatim(state.field(latexStructure), pos)) return null;
  const { from, to, opener, env } = math;
  const body = state.sliceDoc(math.bodyFrom, math.bodyTo);
  if (!body.trim()) return null;
  const display = opener !== "$" && opener !== "\\(" && env !== "math";
  return { from, to, tex: texOf(body, env), display };
}

/** The body of an environment in the terms of KaTeX, without its numbers. */
function texOf(body: string, env: string | undefined): string {
  const tex = body.replace(/\\label\s*\{[^{}]*\}/g, "");
  const kind = env?.replace("*", "");
  if (!kind || /^(?:equation|displaymath|math)$/.test(kind)) return tex;
  if (kind === "eqnarray") return `\\begin{array}{rcl}${tex}\\end{array}`;
  const known = kind === "flalign" ? "align*" : kind === "multline" ? "gather*" : `${kind}*`;
  return `\\begin{${known}}${tex}\\end{${known}}`;
}

async function render(view: EditorView, { tex, display }: MathSpan): Promise<HTMLElement | null> {
  const [{ renderMath }, macros] = await Promise.all([import("./math-render"), projectMacros()]);
  // This file may define more, saved or not.
  return renderMath(tex, display, { ...macros, ...macrosIn(view.state.doc.toString()) });
}

const cardOf = (formula: HTMLElement | null): HTMLElement => {
  const dom = document.createElement("div");
  dom.className = "cm-math-preview";
  if (formula) dom.append(formula);
  return dom;
};

/** The formula that the cursor is in, and where its card hangs. */
interface Shown extends Tooltip {
  from: number;
  to: number;
}
const show = StateEffect.define<Shown | null>();

const shownAtCursor = StateField.define<Shown | null>({
  create: () => null,
  update(shown, tr) {
    for (const effect of tr.effects) if (effect.is(show)) return effect.value;
    if (!shown) return null;
    if (tr.docChanged) {
      shown = {
        ...shown,
        pos: tr.changes.mapPos(shown.pos),
        from: tr.changes.mapPos(shown.from, -1),
        to: tr.changes.mapPos(shown.to, 1),
      };
    }
    const { head } = tr.state.selection.main;
    return head < shown.from || head > shown.to ? null : shown;
  },
  provide: (field) => showTooltip.from(field),
});

/** Short enough to feel live, long enough not to render every keystroke. */
const PAUSE_MS = 120;

const followCursor = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined;
    /** Goes up when what is being rendered is no longer what is wanted. */
    private wanted = 0;
    private readonly card = cardOf(null);
    private readonly create = () => ({ dom: this.card });
    /** The formula that was put away with Escape, until the cursor leaves it. */
    private dismissed: { from: number; to: number } | null = null;

    constructor(private readonly view: EditorView) {}

    update(update: ViewUpdate): void {
      if (this.dismissed) {
        const from = update.changes.mapPos(this.dismissed.from, -1);
        const to = update.changes.mapPos(this.dismissed.to, 1);
        const { head } = update.state.selection.main;
        this.dismissed = head < from || head > to ? null : { from, to };
      }
      if (update.docChanged || update.selectionSet || update.focusChanged) {
        this.wanted++;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.refresh().catch((e: unknown) =>
            recordError("math-preview", "showing a formula failed", e),
          );
        }, PAUSE_MS);
      }
    }

    dismiss(): void {
      const shown = this.view.state.field(shownAtCursor);
      if (!shown) return;
      this.dismissed = { from: shown.from, to: shown.to };
      this.view.dispatch({ effects: show.of(null) });
    }

    private async refresh(): Promise<void> {
      const { view, wanted } = this;
      const { state } = view;
      const span = view.hasFocus ? mathAt(state, state.selection.main.head) : null;
      const shown = state.field(shownAtCursor);
      if (this.dismissed) return;
      if (!span) {
        if (shown) view.dispatch({ effects: show.of(null) });
        return;
      }
      const formula = await render(view, span);
      if (this.wanted !== wanted) return;
      // Half typed. What was there last says more than an empty space.
      if (!formula) {
        if (shown?.from !== span.from) view.dispatch({ effects: show.of(null) });
        return;
      }
      this.card.replaceChildren(formula);
      const { from, to } = span;
      // A long one starts above the window, where nothing can hang from it.
      const top = view.coordsAtPos(from)?.top;
      const pos =
        top !== undefined && top < view.scrollDOM.getBoundingClientRect().top
          ? state.doc.lineAt(state.selection.main.head).from
          : from;
      view.dispatch({ effects: show.of({ from, to, pos, above: true, create: this.create }) });
    }

    destroy(): void {
      clearTimeout(this.timer);
    }
  },
  {
    provide: (plugin) =>
      keymap.of([
        {
          key: "Escape",
          run: (view) => {
            view.plugin(plugin)?.dismiss();
            // Escape has more to do, in the vim mode above all.
            return false;
          },
        },
      ]),
  },
);

const onHover = hoverTooltip(async (view, pos) => {
  const span = mathAt(view.state, pos);
  if (!span || view.state.field(shownAtCursor)?.from === span.from) return null;
  const formula = await render(view, span);
  return (
    formula && {
      pos: span.from,
      end: span.to,
      above: true,
      create: () => ({ dom: cardOf(formula) }),
    }
  );
});

export function mathPreview(): Extension {
  return [latexStructure, shownAtCursor, followCursor, onHover];
}
