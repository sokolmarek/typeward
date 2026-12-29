import { createSignal } from "solid-js";
import type { Diagnostic } from "~/adapters/types";
import { t } from "~/i18n";
import { activeFile, lastResult, requestGotoProblem } from "~/stores/editor-store";
import { currentCursorLine, currentProblemLine } from "~/stores/editor-view-store";
import { requestLogsTab, revealCompileErrors } from "~/stores/ui-store";
import { onePaneAtATime, setActivePane } from "~/stores/viewport-store";
import { describeIpcError } from "~/lib/errors";
import { notifyChoice } from "~/lib/toast";

/** The problem a step last went to. The logs panel marks its card. */
const [currentProblem, setCurrentProblem] = createSignal<Diagnostic | null>(null);
export { currentProblem };

/** The problems worth stepping through: the errors, or the warnings of a build
 *  without any. Only those with a line of their own in the project. */
function steps(diagnostics: Diagnostic[]): Diagnostic[] {
  const of = (severity: Diagnostic["severity"]) =>
    diagnostics.filter((d) => d.severity === severity);
  const errors = of("error");
  const list = errors.length > 0 ? errors : of("warning");
  const files = [...new Set(list.map((d) => d.file))];
  const seen = new Set<string>();
  return list
    .filter((d) => {
      // Two problems on one line are one stop.
      const place = `${d.file}:${d.line}`;
      if ((d.scope ?? "project") !== "project" || seen.has(place)) return false;
      seen.add(place);
      return true;
    })
    .sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file) || a.line - b.line);
}

/** The next stop from a place in the project, around the end if need be. */
export function nextProblem(
  diagnostics: Diagnostic[],
  from: { file: string; line: number } | null,
  direction: 1 | -1,
  /** Where a problem of that file is after the edits made since the build. */
  lineOf: (problem: Diagnostic) => number = (d) => d.line,
): Diagnostic | null {
  const list = steps(diagnostics);
  if (direction < 0) list.reverse();
  if (!list.some((d) => d.file === from?.file)) return list[0] ?? null;
  const { file, line } = from!;
  const ahead = list.find((d) => d.file === file && (lineOf(d) - line) * direction > 0);
  if (ahead) return ahead;
  return list[list.map((d) => d.file).lastIndexOf(file) + 1] ?? list[0];
}

export function hasProblems(): boolean {
  return !!lastResult()?.diagnostics.some((d) => d.severity !== "info");
}

/** Take the cursor to the next problem and show what is wrong there. */
export function stepToProblem(direction: 1 | -1): void {
  const file = activeFile()?.relPath;
  const line = currentCursorLine();
  const at = file && line ? { file, line } : null;
  const problem = nextProblem(
    lastResult()?.diagnostics ?? [],
    at,
    direction,
    currentProblemLine,
  );
  if (!problem) {
    // Nothing has a line to go to, so the list is all there is to show.
    revealCompileErrors();
    return;
  }
  const shownLine = problem.file === file ? currentProblemLine(problem) : problem.line;
  setCurrentProblem(problem);
  requestLogsTab(problem.severity === "error" ? "errors" : "warnings");
  if (onePaneAtATime()) setActivePane("editor");
  requestGotoProblem(problem);

  const card = document.querySelector("[data-current-problem]");
  if (card && card.getClientRects().length > 0) {
    card.scrollIntoView({ block: "nearest" });
    return;
  }
  // The list is not on screen, and a jump alone does not say what is wrong.
  const place = { file: problem.file, line: shownLine };
  notifyChoice(
    problem.severity === "error"
      ? t("Error in {file}, line {line}", place)
      : t("Warning in {file}, line {line}", place),
    describeIpcError(problem.message),
    [],
    // Until the next step or the next build.
    () => currentProblem() !== problem || !lastResult()?.diagnostics.includes(problem),
  );
}
