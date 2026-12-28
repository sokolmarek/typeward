import { compileState, lastResult } from "~/stores/editor-store";

/** How the last build of this session went, in the words of the bar. */
export interface BuildState {
  kind: "none" | "running" | "ok" | "failed";
  errors: number;
  label: string;
}

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

export function buildState(): BuildState {
  const of = (severity: "error" | "warning") =>
    lastResult()?.diagnostics.filter((d) => d.severity === severity).length ?? 0;
  switch (compileState()) {
    case "idle":
      break;
    case "compiling":
      return { kind: "running", errors: 0, label: "Compiling. Show the build log" };
    case "error": {
      const errors = of("error");
      const what = errors > 0 ? `Compile failed, ${count(errors, "error")}` : "Compile failed";
      return { kind: "failed", errors, label: `${what}. Show the build log` };
    }
    case "ok": {
      if (lastResult()?.seeded) break;
      const warnings = of("warning");
      const what = warnings > 0 ? `Compiled with ${count(warnings, "warning")}` : "Compiled";
      return { kind: "ok", errors: 0, label: `${what}. Show the build log` };
    }
  }
  return { kind: "none", errors: 0, label: "Show the build log" };
}

/** The PDF to hand on. A failed build may have left half a file in its place. */
export const goodPdf = (): string | null =>
  compileState() === "error" ? null : (lastResult()?.outputPath ?? null);
