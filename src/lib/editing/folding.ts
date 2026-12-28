import {
  codeFolding,
  foldable,
  foldedRanges,
  foldEffect,
  foldGutter,
  foldService,
  unfoldAll,
  unfoldCode,
} from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { EditorLanguage } from "~/adapters/languages";
import { t } from "~/i18n";
import { foldRange, inVerbatim, latexStructure, typstStructure } from "~/lib/editing/structure";

export { unfoldAll, unfoldCode };

const foldTheme = EditorView.theme({
  ".cm-lineNumbers .cm-gutterElement": { paddingRight: "2px" },
  ".cm-foldGutter .cm-gutterElement": {
    width: "14px",
    cursor: "pointer",
    color: "var(--color-fg-3)",
  },
  // A chevron: two sides of a rotated square, so it follows the text size.
  ".cm-fold-marker": {
    display: "inline-block",
    width: "0.4em",
    height: "0.4em",
    margin: "0 0 0.2em 0.25em",
    borderRight: "1.5px solid currentColor",
    borderBottom: "1.5px solid currentColor",
    transform: "rotate(45deg)",
    opacity: "0",
  },
  ".cm-gutters:hover .cm-fold-marker": { opacity: "1" },
  "@media (hover: none)": { ".cm-fold-marker": { opacity: "0.6" } },
  ".cm-fold-marker.cm-fold-marker-closed": {
    marginBottom: "0.1em",
    transform: "rotate(-45deg)",
    color: "var(--color-fg-1)",
    opacity: "1",
  },
  ".cm-foldPlaceholder": {
    background: "var(--color-control-fill)",
    border: "1px solid var(--color-control-stroke)",
    borderRadius: "5px",
    color: "var(--color-fg-2)",
    margin: "0 2px",
    padding: "0 6px",
  },
});

function foldMarker(open: boolean): HTMLElement {
  const span = document.createElement("span");
  span.className = open ? "cm-fold-marker" : "cm-fold-marker cm-fold-marker-closed";
  span.title = open ? t("Fold") : t("Unfold");
  return span;
}

/** Folding for one language, with the gutter that shows where it is possible. */
export function folding(language: EditorLanguage): Extension {
  // Markdown brings its own fold ranges with its syntax tree.
  const structure =
    language === "latex" ? latexStructure : language === "typst" ? typstStructure : null;
  return [
    structure
      ? [
          structure,
          foldService.of((state, from, to) => {
            const marks = state.field(structure);
            const range = foldRange(state.doc, marks, from, to);
            // A listing can hold LaTeX, which is only text there.
            return range && language === "latex" && inVerbatim(marks, from) ? null : range;
          }),
        ]
      : [],
    codeFolding(),
    foldGutter({ markerDOM: foldMarker }),
    foldTheme,
  ];
}

const isFolded = (state: EditorState, from: number, to: number): boolean => {
  let found = false;
  foldedRanges(state).between(from, from, (a, b) => {
    if (a === from && b === to) found = true;
  });
  return found;
};

/** Fold the innermost open section, environment or block around the cursor. */
export function foldAtCursor(view: EditorView): boolean {
  const { state } = view;
  const { head } = state.selection.main;
  for (let n = state.doc.lineAt(head).number; n > 0; n--) {
    const line = state.doc.line(n);
    const range = foldable(state, line.from, line.to);
    if (!range || range.to < head || isFolded(state, range.from, range.to)) continue;
    view.dispatch({
      effects: [
        foldEffect.of(range),
        EditorView.announce.of(
          t("Folded lines {from} to {to}", { from: n + 1, to: state.doc.lineAt(range.to).number }),
        ),
      ],
      // The text around the cursor is hidden now, so it waits in front of it.
      selection: { anchor: range.from },
    });
    return true;
  }
  return false;
}

/**
 * Fold everything, the parts of folded parts too, so that opening a chapter
 * shows its sections and not all of its text.
 */
export function foldAll(view: EditorView): boolean {
  const { state } = view;
  const { head } = state.selection.main;
  let anchor = head;
  const effects = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const range = foldable(state, line.from, line.to);
    if (!range) continue;
    effects.push(foldEffect.of(range));
    // The first one around the cursor is the outermost.
    if (anchor === head && range.from < head && range.to > head) anchor = range.from;
  }
  if (effects.length === 0) return false;
  view.dispatch({ effects, selection: { anchor } });
  return true;
}
