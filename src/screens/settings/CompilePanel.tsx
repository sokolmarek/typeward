import { Check } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createResource } from "solid-js";
import { withShortcut } from "~/commands/registry";
import { zoomLabel, type ZoomMode } from "~/components/pdf/zoom";
import { Button } from "~/components/primitives/Button";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { latexmkRuns, shortToolVersion } from "~/lib/compile-readiness";
import { inBackground } from "~/lib/in-background";
import { isTauriMobile } from "~/lib/platform";
import {
  type CompileEngine,
  compileEngine,
  compileOffline,
  editorSettings,
  setCompileEngine,
  setCompileOffline,
  setTypstEngine,
  typstEngine,
  updateEditorSetting,
} from "~/stores/settings-store";
import { Card, SelectRow, ToggleRow } from "./panel-parts";
import { TabletLatexRows } from "./TabletLatexRows";

interface EngineStatus {
  text: string;
  tone: "ok" | "warn" | "err";
}

const ENGINE_STATUS_COLOR: Record<EngineStatus["tone"], string> = {
  ok: "var(--color-ok)",
  warn: "var(--color-warn)",
  err: "var(--color-err)",
};

const nameAndVersion = (name: string, version: string | null | undefined): string =>
  [name, shortToolVersion(version ?? null)].filter(Boolean).join(" ");

/** One status line for the selected engine from the detect_tex probe. Red only
 *  when the SELECTED engine cannot work; degraded-but-working states warn. */
const engineStatusFor = (
  probe: ipc.EngineProbe | null,
  engine: CompileEngine,
): EngineStatus | null => {
  if (!probe) return null;
  const installed = (name: string) =>
    probe.engines.find((e) => e.name === name && e.installed);
  if (engine === "tectonic") {
    const tectonic = installed("tectonic");
    if (tectonic) {
      const tool = nameAndVersion("tectonic", tectonic.version);
      return { text: t("{tool} found", { tool }), tone: "ok" };
    }
    // The probe already checks the sidecar before PATH, so reaching here means
    // this build does not ship it (ARM64 builds do not) and none is installed.
    return {
      text: t("tectonic isn't installed and this build doesn't include it. Install it, or switch the engine"),
      tone: "err",
    };
  }
  if (engine !== "system-tex") return null;
  const latexmk = installed("latexmk");
  if (probe.anyLatexAvailable) {
    const builder = latexmkRuns(probe)
      ? nameAndVersion("latexmk", latexmk?.version)
      : latexmk
        ? t("latexmk does not run without Perl, so Typeward repeats the engine itself")
        : t("latexmk is missing, so Typeward repeats the engine itself");
    const found = installed("pdflatex") ? [t("{tool} found", { tool: "pdflatex" })] : [];
    return { text: [builder, ...found].join(" · "), tone: "ok" };
  }
  // Only point at Tectonic when this machine can actually use it (bundled in
  // the build, or installed): ARM64 builds ship without the sidecar.
  const tectonicAvailable = probe.tectonicBundled || Boolean(installed("tectonic"));
  if (latexmk) {
    return {
      text: tectonicAvailable
        ? t("latexmk found but no TeX engine. Install a TeX distribution or switch to Tectonic")
        : t("latexmk found but no TeX engine. Install a TeX distribution"),
      tone: "err",
    };
  }
  return {
    text: tectonicAvailable
      ? t("No TeX installation detected; the Tectonic engine runs without one")
      : t("No TeX installation detected. Install a TeX distribution to compile LaTeX"),
    tone: "err",
  };
};

const DEFAULT_ZOOMS: ZoomMode[] = ["fit-width", "fit-page", 80, 90, 100, 125, 150];

export const CompilePanel: Component = () => {
  // Mirror of the Ollama probe pattern: surface whether the selected engine
  // can actually run, right under the picker instead of only at compile time.
  const [texProbe, { refetch: refetchTexProbe }] = createResource(
    () => !isTauriMobile(),
    async (enabled) => (enabled ? await ipc.detectTex().catch(() => null) : null),
  );
  const engineStatus = () => engineStatusFor(texProbe() ?? null, compileEngine());
  const typstHint = () => {
    const found = texProbe()?.engines.find((e) => e.name === "typst" && e.installed);
    const base = t("Automatic uses the typst tool installed on this computer, or the built-in compiler when there is none. Jumping between source and PDF needs the built-in one.");
    if (!texProbe()) return base;
    const result = found
      ? t("Found {tool}.", { tool: nameAndVersion("typst", found.version) })
      : t("No typst tool found.");
    return `${base} ${result}`;
  };

  return (
    <div class="space-y-3">
      <Card
        title={t("Compilation")}
        subtitle={t("How your project compiles to PDF when you write.")}
      >
        <Show when={!isTauriMobile()}>
          <SelectRow
            setting="latex-engine"
            hint={t("Default for projects without their own build settings (set those in the editor's build menu). System TeX uses your local install; Tectonic is self-contained.")}
            value={compileEngine()}
            options={[
              { value: "system-tex", label: t("System TeX") },
              { value: "tectonic", label: "Tectonic" },
            ]}
            onChange={setCompileEngine}
          />
          <div
            class="flex items-center gap-2 border-t border-glass-stroke px-5 py-2.5"
            data-setting="latex-engine"
          >
            <Show
              when={engineStatus()}
              fallback={
                <span class="text-xs text-fg-3">
                  {texProbe.loading ? t("Checking installed TeX tools…") : t("TeX detection unavailable")}
                </span>
              }
            >
              <Show when={engineStatus()!.tone === "ok"}>
                <Check
                  size={12}
                  stroke-width={3}
                  style={{ color: "var(--color-ok)" }}
                />
              </Show>
              <span
                class={`select-text text-xs ${engineStatus()!.tone === "ok" ? "text-fg-2" : ""}`}
                style={
                  engineStatus()!.tone === "ok"
                    ? undefined
                    : { color: ENGINE_STATUS_COLOR[engineStatus()!.tone] }
                }
              >
                {engineStatus()!.text}
              </span>
            </Show>
            <Button
              variant="ghost"
              size="sm"
              class="ml-auto h-7"
              loading={texProbe.loading}
              onClick={() => inBackground(refetchTexProbe())}
            >
              {t("Re-check")}
            </Button>
          </div>
          <SelectRow
            setting="typst-compiler"
            hint={typstHint()}
            value={typstEngine()}
            options={[
              { value: "auto", label: t("Automatic") },
              { value: "builtin", label: t("Built in") },
              { value: "cli", label: t("Installed typst") },
            ]}
            onChange={setTypstEngine}
          />
        </Show>
        <Show when={isTauriMobile()}>
          <TabletLatexRows />
        </Show>
        <ToggleRow
          setting="compile-offline"
          hint={
            isTauriMobile()
              ? t("The built-in Typst compiler never downloads packages, and the LaTeX packages above are not downloaded. Compile each Typst document once while online first.")
              : t("Tectonic and the built-in Typst compiler never download packages. Compile each document once while online first.")
          }
          checked={compileOffline()}
          onChange={setCompileOffline}
        />
        <ToggleRow
          setting="auto-compile"
          hint={t(
            "Recompile each time autosave writes your changes. {command} always does both, also with this off.",
            { command: withShortcut(t("Save and compile"), "core.save") },
          )}
          checked={editorSettings().autoCompile}
          onChange={(v) => updateEditorSetting("autoCompile", v)}
        />
        <ToggleRow
          setting="stop-on-error"
          hint={
            isTauriMobile()
              ? t("Stop a LaTeX document at its first error. When off, compiling goes on and lists every error.")
              : t("Halt latexmk/pdflatex at the first error. Off = push through and collect every diagnostic in one pass (Tectonic always halts).")
          }
          checked={editorSettings().stopOnFirstError}
          onChange={(v) => updateEditorSetting("stopOnFirstError", v)}
        />
      </Card>

      <Card title={t("PDF preview")} subtitle={t("How the compiled output is displayed.")}>
        <SelectRow
          setting="pdf-zoom"
          hint={t("Zoom level the preview opens at.")}
          value={editorSettings().pdfDefaultZoom}
          options={DEFAULT_ZOOMS.map((zoom) => ({ value: zoom, label: zoomLabel(zoom) }))}
          onChange={(v) => updateEditorSetting("pdfDefaultZoom", v)}
        />
        <ToggleRow
          setting="pdf-invert"
          hint={t("Flip the white page to dark for night reading (only while a dark theme is active).")}
          checked={editorSettings().pdfInvertDark}
          onChange={(v) => updateEditorSetting("pdfInvertDark", v)}
        />
      </Card>
    </div>
  );
};
