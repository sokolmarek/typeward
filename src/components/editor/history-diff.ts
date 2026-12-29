import { t } from "~/i18n";

/**
 * Read-only unified diff of two texts, rendered with `@codemirror/merge`. Small
 * edits are marked inside the line, because a paragraph is often one long line
 * and two whole copies of it say little. The merge package is dynamic-imported so
 * the diff stack stays off the boot path (`check:bundle` budget), like the updater
 * chunk. Rendering inside the editor stack means the `--color-*` theme tokens apply
 * for free.
 */
export async function mountHistoryDiff(
  parent: HTMLElement,
  original: string,
  current: string,
  opts: { hideUnchanged?: boolean } = {},
): Promise<() => void> {
  const [{ unifiedMergeView }, { EditorView }, { EditorState }] = await Promise.all([
    import("@codemirror/merge"),
    import("@codemirror/view"),
    import("@codemirror/state"),
  ]);

  const theme = EditorView.theme({
    "&": {
      fontSize: "12px",
      background: "transparent",
      color: "var(--color-fg-1)",
    },
    ".cm-content": {
      fontFamily: "var(--font-mono)",
      padding: "8px 0",
    },
    ".cm-gutters": {
      background: "transparent",
      border: "none",
      color: "var(--color-fg-3)",
    },
    ".cm-line, .cm-deletedLine": {
      position: "relative",
      paddingLeft: "20px",
    },
    // A sign as well as a color, for readers who cannot tell the two apart.
    ".cm-changedLine::before, .cm-deletedLine::before": {
      position: "absolute",
      left: "6px",
      fontWeight: "600",
    },
    ".cm-changedLine::before": { content: "'+'", color: "var(--color-ok)" },
    ".cm-deletedLine::before": { content: "'\u2212'", color: "var(--color-err)" },
    "&.cm-merge-b .cm-changedLine": {
      background: "color-mix(in srgb, var(--color-ok) 10%, transparent)",
    },
    // Neither added nor removed as a whole, so the words in it have the color.
    ".cm-inlineChangedLine": { background: "var(--color-control-fill)" },
    "&.cm-merge-b .cm-changedText": {
      background: "color-mix(in srgb, var(--color-ok) 28%, transparent)",
      textDecoration: "underline",
      textDecorationColor: "color-mix(in srgb, var(--color-ok) 70%, transparent)",
      textUnderlineOffset: "3px",
    },
    "&.cm-merge-b .cm-deletedChunk": {
      background: "color-mix(in srgb, var(--color-err) 10%, transparent)",
      paddingLeft: "0",
    },
    "&.cm-merge-b .cm-deletedText, &.cm-merge-b .cm-deletedChunk .cm-deletedText": {
      background: "color-mix(in srgb, var(--color-err) 26%, transparent)",
      textDecoration: "line-through",
      textDecorationColor: "color-mix(in srgb, var(--color-err) 70%, transparent)",
    },
    "&.cm-editor .cm-collapsedLines": {
      background: "var(--color-control-fill)",
      color: "var(--color-fg-2)",
    },
  });

  const view = new EditorView({
    parent,
    doc: current,
    extensions: [
      EditorState.readOnly.of(true),
      // The merge package puts the number in the place of the "$".
      EditorState.phrases.of({ "$ unchanged lines": t("{n} unchanged lines", { n: "$" }) }),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
      unifiedMergeView({
        original,
        mergeControls: false,
        gutter: false,
        allowInlineDiffs: true,
        syntaxHighlightDeletions: false,
        // Two unrelated long texts would otherwise hold the window for seconds.
        diffConfig: { scanLimit: 500, timeout: 500 },
        collapseUnchanged: opts.hideUnchanged ? { margin: 3, minSize: 4 } : undefined,
      }),
      theme,
    ],
  });
  return () => view.destroy();
}
