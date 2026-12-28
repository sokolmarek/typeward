import { linter, type Diagnostic as Mark } from "@codemirror/lint";
import {
  ChangeSet,
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import { GutterMarker, gutterLineClass, ViewPlugin } from "@codemirror/view";
import { createEffect, createRoot, on } from "solid-js";
import { usesTectonic } from "~/adapters/latex/build-config";
import type { Diagnostic } from "~/adapters/types";
import { diagnosticHelp } from "~/lib/diagnostic-help";
import { describeIpcError } from "~/lib/errors";
import { compileState, lastResult, project } from "~/stores/editor-store";
import { setProblemFinder } from "~/stores/editor-view-store";

/** The part of its line a problem is about, or all of the line's text. */
export function problemRange(
  doc: Text,
  problem: Pick<Diagnostic, "line" | "col" | "endLine" | "endCol" | "context">,
): { from: number; to: number } {
  const line = doc.line(Math.max(1, Math.min(doc.lines, problem.line)));
  const whole = {
    from: line.from + (line.text.length - line.text.trimStart().length),
    to: line.from + line.text.trimEnd().length,
  };
  if (whole.to <= whole.from) return { from: line.from, to: line.from };

  if (problem.col !== undefined) {
    const from = Math.min(line.from + problem.col - 1, line.to);
    // A call can go on for a page. Its first line is enough to find it.
    const goesOn = (problem.endLine ?? line.number) > line.number;
    const end = goesOn ? whole.to : Math.min(line.from + (problem.endCol ?? 1) - 1, line.to);
    if (end > from) return { from, to: end };
    const next = /^\S+/.exec(doc.sliceString(from, line.to))?.[0].length ?? 0;
    if (next > 0) return { from, to: from + next };
    // Something is missing here, behind the word before.
    const before = /\S+(?=\s*$)/.exec(doc.sliceString(line.from, from));
    return before
      ? { from: line.from + before.index, to: line.from + before.index + before[0].length }
      : whole;
  }

  // TeX quotes the line up to where it stopped, right behind the command or
  // the character it could not digest. A long line loses its beginning.
  const read = problem.context?.trimEnd().replace(/^\.\.\./, "") ?? "";
  const culprit = /(?:\\(?:[A-Za-z@]+|.)|[&$^_#{}])$/.exec(read)?.[0];
  if (!culprit) return whole;
  const start = line.text.indexOf(read);
  const at = start < 0 ? line.text.lastIndexOf(culprit) : start + read.length - culprit.length;
  return at < 0 ? whole : { from: line.from + at, to: line.from + at + culprit.length };
}

const undefinedReference = /^(?:LaTeX Warning: )?Reference [`'].*undefined/;

interface BuildMark extends Mark {
  problem: Diagnostic;
}

function marksFor(relPath: string, doc: Text): BuildMark[] {
  return (lastResult()?.diagnostics ?? [])
    .filter(
      (d) =>
        d.file === relPath &&
        (d.scope ?? "project") === "project" &&
        (d.severity === "error" || d.severity === "warning") &&
        // The label check marks these as they are typed, without a build.
        !undefinedReference.test(d.message),
    )
    .map((d) => ({
      ...problemRange(doc, d),
      problem: d,
      severity: d.severity === "error" ? "error" : "warning",
      source: "build",
      markClass: `cm-lint-build-${d.severity}`,
      message: d.message,
      renderMessage: () => renderMessage(d),
    }));
}

function renderMessage(problem: Diagnostic): Node {
  const wrap = document.createElement("div");
  wrap.className = "cm-lint-message";
  wrap.textContent = describeIpcError(problem.message);
  const help = diagnosticHelp(problem, usesTectonic(project()));
  if (help) {
    const line = document.createElement("div");
    line.className = "cm-lint-help";
    line.textContent = help;
    wrap.appendChild(line);
  }
  return wrap;
}

const buildStarted = StateEffect.define<null>();
const buildEnded = StateEffect.define<BuildMark[] | null>();

interface BuildMarks {
  marks: BuildMark[];
  /** What the running build reads, and what was typed since. Its line numbers
   *  are about that text and not about the one on screen when it ends. */
  building: { doc: Text; since: ChangeSet } | null;
}

function mapMarks(marks: BuildMark[], changes: ChangeSet): BuildMark[] {
  return marks.flatMap((mark) => {
    const from = changes.mapPos(mark.from, 1);
    const to = changes.mapPos(mark.to, -1);
    // The text it was about is gone, and the problem most likely with it.
    if (mark.to > mark.from && to <= from) return [];
    return [{ ...mark, from, to: Math.max(from, to) }];
  });
}

const buildMarksField = StateField.define<BuildMarks>({
  create: () => ({ marks: [], building: null }),
  update(value, tr) {
    let { marks, building } = value;
    if (tr.docChanged) {
      marks = mapMarks(marks, tr.changes);
      building &&= { doc: building.doc, since: building.since.compose(tr.changes) };
    }
    for (const effect of tr.effects) {
      if (effect.is(buildStarted)) {
        building = { doc: tr.newDoc, since: ChangeSet.empty(tr.newDoc.length) };
      } else if (effect.is(buildEnded)) {
        if (effect.value) marks = effect.value;
        building = null;
      }
    }
    return marks === value.marks && building === value.building ? value : { marks, building };
  },
});

class LineClass extends GutterMarker {
  constructor(readonly elementClass: string) {
    super();
  }
}
const errorLine = new LineClass("cm-build-error-line");
const warningLine = new LineClass("cm-build-warning-line");

const lineNumberColors = gutterLineClass.compute([buildMarksField], (state) => {
  const worst = new Map<number, LineClass>();
  for (const mark of state.field(buildMarksField).marks) {
    const at = state.doc.lineAt(Math.min(mark.from, state.doc.length)).from;
    if (worst.get(at) !== errorLine) {
      worst.set(at, mark.severity === "error" ? errorLine : warningLine);
    }
  }
  return RangeSet.of([...worst].map(([at, marker]) => marker.range(at)), true);
});

/**
 * Marks the errors and warnings of the last build in the text of one file, and
 * colors their line numbers. They move with the text until the next build.
 */
export function buildMarks(relPath: string): Extension {
  const followBuild = ViewPlugin.define((view) => ({
    destroy: createRoot((dispose) => {
      setProblemFinder(view, (problem) =>
        view.state.field(buildMarksField).marks.find((m) => m.problem === problem),
      );
      // First, so that the marks still find the text the build has read.
      createEffect(
        on(lastResult, () => {
          const { building } = view.state.field(buildMarksField);
          const marks = building
            ? mapMarks(marksFor(relPath, building.doc), building.since)
            : marksFor(relPath, view.state.doc);
          view.dispatch({ effects: buildEnded.of(marks) });
        }, { defer: true }),
      );
      createEffect(
        on(compileState, (state) => {
          if (state === "compiling") view.dispatch({ effects: buildStarted.of(null) });
          // Stopped builds leave no result, and the marks of the one before.
          else if (view.state.field(buildMarksField).building) {
            view.dispatch({ effects: buildEnded.of(null) });
          }
        }, { defer: true }),
      );
      return dispose;
    }),
  }));
  return [
    buildMarksField.init((state: EditorState) => ({
      marks: marksFor(relPath, state.doc),
      building: null,
    })),
    lineNumberColors,
    followBuild,
    linter((view) => view.state.field(buildMarksField).marks, {
      delay: 100,
      needsRefresh: (update) =>
        update.transactions.some((tr) => tr.effects.some((e) => e.is(buildEnded))),
    }),
  ];
}
