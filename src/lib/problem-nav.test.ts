import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import type { Diagnostic } from "~/adapters/types";
import { currentProblem, hasProblems, nextProblem, stepToProblem } from "./problem-nav";
import {
  gotoSourceIntent,
  openFile,
  resetTabs,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import {
  getActiveEditorView,
  setActiveEditorView,
  setCursorLine,
} from "~/stores/editor-view-store";
import { logsTabIntent } from "~/stores/ui-store";
import { pendingToasts } from "~/lib/toast";

const problem = (file: string, line: number, over: Partial<Diagnostic> = {}): Diagnostic => ({
  severity: "error",
  file,
  line,
  message: `${file}:${line}`,
  source: "compile",
  scope: "project",
  ...over,
});

const walk = (list: Diagnostic[], direction: 1 | -1, start: [string, number] | null) => {
  let at = start && { file: start[0], line: start[1] };
  return Array.from({ length: 5 }, () => {
    const next = nextProblem(list, at, direction)!;
    at = { file: next.file, line: next.line };
    return next.message;
  });
};

describe("nextProblem", () => {
  const list = [
    problem("main.tex", 1, { scope: "root-fallback" }),
    problem("ch/two.tex", 9),
    problem("ch/two.tex", 4),
    problem("hyperref.sty", 80, { scope: "external" }),
    problem("ch/two.tex", 4, { message: "same line" }),
    problem("ch/one.tex", 7),
    problem("ch/one.tex", 2, { severity: "warning" }),
  ];

  it("goes through the errors of every file and starts over", () => {
    const all = ["ch/two.tex:4", "ch/two.tex:9", "ch/one.tex:7", "ch/two.tex:4", "ch/two.tex:9"];
    expect(walk(list, 1, null)).toEqual(all);
    expect(walk(list, 1, ["refs.bib", 3])).toEqual(all);
    expect(walk(list, 1, ["ch/two.tex", 5])[0]).toBe("ch/two.tex:9");
    expect(walk(list, -1, ["ch/two.tex", 5])).toEqual([
      "ch/two.tex:4",
      "ch/one.tex:7",
      "ch/two.tex:9",
      "ch/two.tex:4",
      "ch/one.tex:7",
    ]);
  });

  it("uses the warnings only when there is no error", () => {
    const warnings = list.filter((d) => d.severity === "warning");
    expect(walk(warnings, 1, null)[0]).toBe("ch/one.tex:2");
    expect(nextProblem([problem("main.tex", 1, { severity: "info" })], null, 1)).toBeNull();
  });

  it("moves on from a line that no longer exists", () => {
    const from = { file: "ch/two.tex", line: 3 };
    const lineOf = (d: Diagnostic) => Math.min(d.line, 3);
    expect(nextProblem(list, from, 1, lineOf)?.message).toBe("ch/one.tex:7");
  });
});

describe("stepToProblem", () => {
  afterEach(() => {
    // Before it measures itself, which jsdom cannot do.
    getActiveEditorView()?.destroy();
    setActiveEditorView(null);
    resetTabs();
    setProject(null);
    setLastResult(null);
  });

  it("opens the place, picks the list, and says what is wrong when no list shows it", () => {
    setProject({ rootPath: "/A", rootFile: "main.typ", format: "typst", name: "A" });
    openFile({ path: "/A/main.typ", relPath: "main.typ", content: "a\nb\n", dirty: false });
    setActiveEditorView(new EditorView({ doc: "a\nb\n" }));
    const first = problem("main.typ", 2, { message: "unclosed delimiter" });
    const second = problem("part.typ", 1, { message: "unknown variable: foo" });
    setLastResult({ ok: false, diagnostics: [first, second], log: "", durationMs: 1 });
    expect(hasProblems()).toBe(true);

    stepToProblem(1);
    expect(currentProblem()).toBe(first);
    expect(gotoSourceIntent()).toMatchObject({ relPath: "main.typ", line: 2 });
    expect(logsTabIntent()?.tab).toBe("errors");
    const toast = pendingToasts().at(-1)!;
    expect(toast.title).toBe("Error in main.typ, line 2");
    expect(toast.description).toBe("unclosed delimiter");
    expect(toast.until?.()).toBe(false);

    setCursorLine(2);
    stepToProblem(1);
    expect(gotoSourceIntent()).toMatchObject({ relPath: "part.typ", line: 1 });
    // The toast of the problem before goes away by itself, and the last one
    // does with the next build.
    expect(toast.until?.()).toBe(true);
    const last = pendingToasts().at(-1)!;
    expect(last.until?.()).toBe(false);
    setLastResult({ ok: true, diagnostics: [], log: "", durationMs: 1 });
    expect(last.until?.()).toBe(true);
  });
});
