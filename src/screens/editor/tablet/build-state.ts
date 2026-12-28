import { t, tn } from "~/i18n";
import { compileState, lastResult } from "~/stores/editor-store";

/** How the last build of this session went, in the words of the bar. */
export interface BuildState {
  kind: "none" | "running" | "ok" | "failed";
  errors: number;
  label: string;
}

const withLog = (result: string): string => t("{result}. Show the build log", { result });

export function buildState(): BuildState {
  const of = (severity: "error" | "warning") =>
    lastResult()?.diagnostics.filter((d) => d.severity === severity).length ?? 0;
  switch (compileState()) {
    case "idle":
      break;
    case "compiling":
      return { kind: "running", errors: 0, label: withLog(t("Compiling")) };
    case "error": {
      const errors = of("error");
      const result =
        errors > 0
          ? tn(errors, "Compile failed, {n} error", "Compile failed, {n} errors")
          : t("Compile failed");
      return { kind: "failed", errors, label: withLog(result) };
    }
    case "ok": {
      if (lastResult()?.seeded) break;
      const warnings = of("warning");
      const result =
        warnings > 0
          ? tn(warnings, "Compiled with {n} warning", "Compiled with {n} warnings")
          : t("Compiled");
      return { kind: "ok", errors: 0, label: withLog(result) };
    }
  }
  return { kind: "none", errors: 0, label: t("Show the build log") };
}

/** The PDF to hand on. A failed build may have left half a file in its place. */
export const goodPdf = (): string | null =>
  compileState() === "error" ? null : (lastResult()?.outputPath ?? null);
