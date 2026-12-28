import { Check } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createResource } from "solid-js";
import { withShortcut } from "~/commands/registry";
import { zoomLabel, type ZoomMode } from "~/components/pdf/zoom";
import { Button } from "~/components/primitives/Button";
import * as ipc from "~/ipc";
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
import { Card, Row, SelectRow, ToggleRow } from "./panel-parts";

const ENGINE_LABEL: Record<CompileEngine, string> = {
  "system-tex": "System TeX",
  tectonic: "Tectonic",
  "texlive-wasm": "TeX Live (WASM)",
};

const TYPST_ENGINE_LABEL: Record<ipc.TypstEngine, string> = {
  auto: "Automatic",
  builtin: "Built in",
  cli: "Installed typst",
};

interface EngineStatus {
  text: string;
  tone: "ok" | "warn" | "err";
}

const ENGINE_STATUS_COLOR: Record<EngineStatus["tone"], string> = {
  ok: "var(--color-ok)",
  warn: "var(--color-warn)",
  err: "var(--color-err)",
};

/** Short "4.86a"-style version out of a full `--version` banner line. */
const shortToolVersion = (raw: string | null): string | null =>
  raw?.match(/\d+(?:\.\d+)+[a-z]?/i)?.[0] ?? null;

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
      const v = shortToolVersion(tectonic.version);
      return { text: `tectonic${v ? ` ${v}` : ""} found`, tone: "ok" };
    }
    // The probe already checks the sidecar before PATH, so reaching here means
    // this build does not ship it (ARM64 builds do not) and none is installed.
    return {
      text: "tectonic isn't installed and this build doesn't include it. Install it, or switch the engine",
      tone: "err",
    };
  }
  if (engine !== "system-tex") return null;
  const latexmk = installed("latexmk");
  if (latexmk && probe.anyLatexAvailable) {
    const v = shortToolVersion(latexmk.version);
    return {
      text: `latexmk${v ? ` ${v}` : ""}${installed("pdflatex") ? " · pdflatex found" : ""}`,
      tone: "ok",
    };
  }
  if (probe.anyLatexAvailable) {
    return {
      text: "pdflatex only: latexmk is missing, so compiling calls pdflatex directly",
      tone: "warn",
    };
  }
  // Only point at Tectonic when this machine can actually use it (bundled in
  // the build, or installed): ARM64 builds ship without the sidecar.
  const tectonicAvailable = probe.tectonicBundled || Boolean(installed("tectonic"));
  if (latexmk) {
    return {
      text: tectonicAvailable
        ? "latexmk found but no TeX engine. Install a TeX distribution or switch to Tectonic"
        : "latexmk found but no TeX engine. Install a TeX distribution",
      tone: "err",
    };
  }
  return {
    text: tectonicAvailable
      ? "No TeX installation detected; the Tectonic engine runs without one"
      : "No TeX installation detected. Install a TeX distribution to compile LaTeX",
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
    const version = shortToolVersion(found?.version ?? null);
    const base =
      "Automatic uses the typst tool installed on this computer, or the built-in compiler when there is none. Jumping between source and PDF needs the built-in one.";
    if (!texProbe()) return base;
    return found
      ? `${base} Found typst${version ? ` ${version}` : ""}.`
      : `${base} No typst tool found.`;
  };

  // The WASM engine's assets are downloaded per-host/CI, never checked in — so
  // a build can ship without them. Say so here instead of only at compile time.
  const [wasmAssets] = createResource(
    () => compileEngine() === "texlive-wasm",
    async (active) => {
      if (!active) return null;
      const { texliveWasmUnavailableReason } = await import(
        "~/providers/compile/texlive-wasm-assets"
      );
      return await texliveWasmUnavailableReason();
    },
  );

  return (
    <div class="space-y-3">
      <Card
        title="Compilation"
        subtitle="How your project compiles to PDF when you write."
      >
        <Show when={!isTauriMobile()}>
          <SelectRow
            setting="latex-engine"
            hint="Default for projects without their own build settings (set those in the editor's build menu). System TeX uses your local install; Tectonic is self-contained."
            value={compileEngine()}
            options={(["system-tex", "tectonic"] as const).map((value) => ({
              value: value as CompileEngine,
              label: ENGINE_LABEL[value],
            }))}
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
                  {texProbe.loading ? "Checking installed TeX tools…" : "TeX detection unavailable"}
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
              disabled={texProbe.loading}
              onClick={() => void refetchTexProbe()}
            >
              Re-check
            </Button>
          </div>
          <SelectRow
            setting="typst-compiler"
            hint={typstHint()}
            value={typstEngine()}
            options={(["auto", "builtin", "cli"] as const).map((value) => ({
              value: value as ipc.TypstEngine,
              label: TYPST_ENGINE_LABEL[value],
            }))}
            onChange={setTypstEngine}
          />
          <ToggleRow
            setting="compile-offline"
            hint="Tectonic and the built-in Typst compiler never download packages. Compile each document once while online first."
            checked={compileOffline()}
            onChange={setCompileOffline}
          />
        </Show>
        <Show when={compileEngine() === "texlive-wasm"}>
          <Row
            setting="wasm-engine"
            hint="Compiles LaTeX on-device. Its engine and TeX tree assets are downloaded when the app is built."
          >
            <Show
              when={wasmAssets.loading || wasmAssets() !== null}
              fallback={<span class="text-sm text-fg-2">Installed</span>}
            >
              <span
                class="select-text text-right text-xs"
                style={{ color: wasmAssets.loading ? undefined : "var(--color-err)" }}
              >
                {wasmAssets.loading ? "Checking…" : wasmAssets()}
              </span>
            </Show>
          </Row>
        </Show>
        <ToggleRow
          setting="auto-compile"
          hint={`Recompile each time autosave writes your changes. ${withShortcut("Save and compile", "core.save")} always does both, also with this off.`}
          checked={editorSettings().autoCompile}
          onChange={(v) => updateEditorSetting("autoCompile", v)}
        />
        <ToggleRow
          setting="stop-on-error"
          hint="Halt latexmk/pdflatex at the first error. Off = push through and collect every diagnostic in one pass (Tectonic always halts)."
          checked={editorSettings().stopOnFirstError}
          onChange={(v) => updateEditorSetting("stopOnFirstError", v)}
        />
      </Card>

      <Card title="PDF preview" subtitle="How the compiled output is displayed.">
        <SelectRow
          setting="pdf-zoom"
          hint="Zoom level the preview opens at."
          value={editorSettings().pdfDefaultZoom}
          options={DEFAULT_ZOOMS.map((zoom) => ({ value: zoom, label: zoomLabel(zoom) }))}
          onChange={(v) => updateEditorSetting("pdfDefaultZoom", v)}
        />
        <ToggleRow
          setting="pdf-invert"
          hint="Flip the white page to dark for night reading (only while a dark theme is active)."
          checked={editorSettings().pdfInvertDark}
          onChange={(v) => updateEditorSetting("pdfInvertDark", v)}
        />
      </Card>
    </div>
  );
};
