import type { ProjectFormat } from "~/adapters/types";
import type * as ipc from "~/ipc";
import { isTauriAndroid, isTauriMobile } from "~/lib/platform";
import type { CompileEngine } from "~/stores/settings-store";

/** The built-in Typst compiler is in every app but the one for iPad. */
export const compilesTypst = (): boolean => !isTauriMobile() || isTauriAndroid();

/** What compiles LaTeX on this computer, best first. Null when nothing does. */
export function latexEngine(
  probe: ipc.EngineProbe,
): Extract<CompileEngine, "system-tex" | "tectonic"> | null {
  if (probe.anyLatexAvailable) return "system-tex";
  const tectonic =
    probe.tectonicBundled || probe.engines.some((e) => e.name === "tectonic" && e.installed);
  return tectonic ? "tectonic" : null;
}

/**
 * Whether latexmk runs. MiKTeX installs it without the Perl that it needs, and
 * then it is there but has no version to tell.
 */
export const latexmkRuns = (probe: ipc.EngineProbe): boolean =>
  probe.engines.some((e) => e.name === "latexmk" && e.version !== null);

/**
 * The format of the sample, so that it compiles at once and without the
 * internet. Typst is built in. LaTeX qualifies with an installed TeX only:
 * Tectonic downloads its packages the first time.
 */
export function sampleFormat(probe: ipc.EngineProbe | null, engine: CompileEngine): ProjectFormat {
  if (isTauriMobile()) return compilesTypst() ? "typst" : "latex";
  return engine === "system-tex" && probe?.anyLatexAvailable ? "latex" : "typst";
}

/** Short "4.86a"-style version out of a full `--version` banner line. */
export const shortToolVersion = (raw: string | null): string | null =>
  raw?.match(/\d+(?:\.\d+)+[a-z]?/i)?.[0] ?? null;
