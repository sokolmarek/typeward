import { forEachDiagnostic, forceLinting } from "@codemirror/lint";
import { Text } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Diagnostic } from "~/adapters/types";
import { stepToProblem } from "~/lib/problem-nav";
import { pendingToasts } from "~/lib/toast";
import {
  gotoSourceIntent,
  openFile,
  resetCompileState,
  resetTabs,
  setCompileState,
  setLastResult,
  setProject,
} from "~/stores/editor-store";
import { setActiveEditorView, setCursorToProblem } from "~/stores/editor-view-store";
import { buildMarks, problemRange } from "./build-marks";

const doc = ["\\begin{document}", "  Some \\textbf{bold} and \\badcommand here  ", "", "Last $x line."].join("\n");
const problem = (over: Partial<Diagnostic>): Diagnostic => ({
  severity: "error",
  message: "Undefined control sequence.",
  file: "main.tex",
  line: 2,
  scope: "project",
  ...over,
});

describe("problemRange", () => {
  const text = Text.of(doc.split("\n"));
  const marked = (over: Partial<Diagnostic>) => {
    const { from, to } = problemRange(text, problem(over));
    return text.sliceString(from, to);
  };

  it("marks the command TeX stopped at", () => {
    expect(marked({ context: "Some \\textbf {bold} and \\badcommand" })).toBe("\\badcommand");
  });

  it("marks the character, and the right one of several", () => {
    const row = Text.of(["a & b & c & d"]);
    const at = (context: string) => problemRange(row, problem({ line: 1, context })).from;
    expect(at("a & b &")).toBe(6);
    expect(at("... b & c &")).toBe(10);
  });

  it("marks the text of the line when it cannot tell", () => {
    expect(marked({})).toBe("Some \\textbf{bold} and \\badcommand here");
    expect(marked({ context: "\\elsewhere" })).toBe("Some \\textbf{bold} and \\badcommand here");
  });

  it("marks what a compiler with columns names", () => {
    expect(marked({ col: 3, endLine: 2, endCol: 7 })).toBe("Some");
    expect(marked({ col: 3 })).toBe("Some");
    expect(marked({ col: 8, endLine: 4, endCol: 2 })).toBe("\\textbf{bold} and \\badcommand here");
    // Where something is missing there is nothing to underline.
    expect(marked({ line: 4, col: 14 })).toBe("line.");
    expect(marked({ line: 4, col: 8, endLine: 4, endCol: 8 })).toBe("$x");
    expect(marked({ line: 3, col: 1 })).toBe("");
  });

  it("stays inside a text that became shorter", () => {
    expect(marked({ line: 99 })).toBe("Last $x line.");
    expect(marked({ line: 3 })).toBe("");
  });
});

describe("the marks of a build", () => {
  let view: EditorView;
  const build = (diagnostics: Diagnostic[]) => {
    setCompileState("compiling");
    return () => {
      setLastResult({ ok: diagnostics.length === 0, diagnostics, log: "", durationMs: 1 });
      setCompileState(diagnostics.length === 0 ? "ok" : "error");
    };
  };
  const marks = async () => {
    await vi.advanceTimersByTimeAsync(1000);
    forceLinting(view);
    await vi.advanceTimersByTimeAsync(1000);
    const out: string[] = [];
    forEachDiagnostic(view.state, (d, from, to) =>
      out.push(`${d.severity} ${view.state.sliceDoc(from, to)}`),
    );
    return out;
  };
  const open = () => {
    view = new EditorView({ doc, extensions: [lineNumbers(), buildMarks("main.tex")] });
    document.body.appendChild(view.dom);
  };
  const colored = (kind: string) =>
    [...view.dom.querySelectorAll(`.cm-lineNumbers .cm-build-${kind}-line`)].map((e) => e.textContent);

  beforeEach(() => {
    vi.useFakeTimers();
    resetCompileState();
  });
  afterEach(() => {
    view.destroy();
    view.dom.remove();
    vi.useRealTimers();
  });

  it("shows only the problems of this file", async () => {
    open();
    build([
      problem({ context: "\\badcommand" }),
      problem({ line: 4, severity: "warning", message: "Citation `a' undefined" }),
      problem({ line: 1, file: "other.tex" }),
      problem({ line: 1, scope: "root-fallback" }),
      problem({ line: 1, severity: "info", message: "Overfull \\hbox" }),
      problem({ line: 1, severity: "warning", message: "Reference `a' on page 1 undefined" }),
    ])();
    expect(await marks()).toEqual(["error \\badcommand", "warning Last $x line."]);
    expect(colored("error")).toEqual(["2"]);
    expect(colored("warning")).toEqual(["4"]);
  });

  it("finds the lines although the text changed during the build", async () => {
    open();
    const end = build([problem({ context: "\\badcommand" })]);
    view.dispatch({ changes: { from: 0, insert: "% a comment\n\n" } });
    end();
    expect(await marks()).toEqual(["error \\badcommand"]);
    expect(colored("error")).toEqual(["4"]);
  });

  it("moves with the text, and goes with the text it was about", async () => {
    open();
    build([problem({ context: "\\badcommand" })])();
    view.dispatch({ changes: { from: 0, insert: "\n" } });
    expect(await marks()).toEqual(["error \\badcommand"]);
    const at = view.state.doc.toString().indexOf("\\badcommand");
    view.dispatch({ changes: { from: at, to: at + "\\badcommand".length } });
    expect(await marks()).toEqual([]);
    expect(colored("error")).toEqual([]);
  });

  it("is where a step to the next problem goes, also after an edit", () => {
    open();
    setProject({ rootPath: "/A", rootFile: "main.tex", format: "latex", name: "A" });
    openFile({ path: "/A/main.tex", relPath: "main.tex", content: doc, dirty: false });
    setActiveEditorView(view);
    const second = problem({ line: 4, context: "Last $" });
    build([problem({ context: "\\badcommand" }), second])();
    view.dispatch({ changes: { from: 0, insert: "% a comment\n\n\n" } });

    const texts = Array.from({ length: 3 }, () => {
      stepToProblem(1);
      setCursorToProblem(gotoSourceIntent()!.problem!);
      const { head } = view.state.selection.main;
      return `${view.state.doc.lineAt(head).number} ${view.state.sliceDoc(head, head + 4)}`;
    });
    expect(texts).toEqual(["5 \\bad", "7 $x l", "5 \\bad"]);
    expect(pendingToasts().at(-1)?.title).toBe("Error in main.tex, line 5");

    setActiveEditorView(null);
    resetTabs();
    setProject(null);
  });

  it("is gone after the next good build and stays when a build is stopped", async () => {
    open();
    build([problem({})])();
    setCompileState("compiling");
    setCompileState("idle");
    expect(await marks()).toHaveLength(1);
    build([])();
    expect(await marks()).toEqual([]);
  });

  it("is there when the file opens after the build", async () => {
    build([problem({ context: "\\badcommand" })])();
    open();
    expect(await marks()).toEqual(["error \\badcommand"]);
  });
});
