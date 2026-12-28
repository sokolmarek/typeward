import { Check } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createResource } from "solid-js";
import { withShortcut } from "~/commands/registry";
import { Slider } from "~/components/forms/Slider";
import { zoomLabel, type ZoomMode } from "~/components/pdf/zoom";
import { Button } from "~/components/primitives/Button";
import * as ipc from "~/ipc";
import { isTauriMobile } from "~/lib/platform";
import {
  type CompileEngine,
  type EditorKeybindings,
  type EditorSettings,
  type LineHeightMode,
  compileEngine,
  compileOffline,
  editorSettings,
  historyMaxVersions,
  integrationsSettings,
  setCompileEngine,
  setCompileOffline,
  setEditorSettings,
  setHistoryMaxVersions,
  setIntegrationsSettings,
  setTypstEngine,
  typstEngine,
} from "~/stores/settings-store";
import { Card, Row, SelectStub, ToggleRow } from "./panel-parts";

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

export const EditorPanel: Component = () => {
  const update = <K extends keyof EditorSettings>(key: K, value: EditorSettings[K]) => {
    setEditorSettings({ ...editorSettings(), [key]: value });
  };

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
          <Row
            label="Default engine"
            hint="Default for projects without their own build settings (set those in the editor's build menu). System TeX uses your local install; Tectonic is self-contained."
          >
            <SelectStub
              value={ENGINE_LABEL[compileEngine()]}
              options={[
                { value: "system-tex" as CompileEngine, label: "System TeX" },
                { value: "tectonic" as CompileEngine, label: "Tectonic" },
              ]}
              onChange={(v) => setCompileEngine(v as CompileEngine)}
            />
          </Row>
          <div class="flex items-center gap-2 border-t border-glass-stroke px-5 py-2.5">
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
        </Show>
        <Show when={!isTauriMobile()}>
          <Row label="Typst compiler" hint={typstHint()}>
            <SelectStub
              value={TYPST_ENGINE_LABEL[typstEngine()]}
              options={(["auto", "builtin", "cli"] as const).map((value) => ({
                value,
                label: TYPST_ENGINE_LABEL[value],
              }))}
              onChange={(v) => setTypstEngine(v as ipc.TypstEngine)}
            />
          </Row>
          <ToggleRow
            label="Compile offline"
            hint="Tectonic and the built-in Typst compiler never download packages. Compile each document once while online first."
            checked={compileOffline()}
            onChange={setCompileOffline}
          />
        </Show>
        <Show when={compileEngine() === "texlive-wasm"}>
          <Row
            label="TeX Live (WASM) engine"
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
          label="Auto-compile on save"
          hint={withShortcut("Recompile automatically after each save", "core.save") + "."}
          checked={editorSettings().autoCompile}
          onChange={(v) => update("autoCompile", v)}
        />
        <ToggleRow
          label="Stop on first error"
          hint="Halt latexmk/pdflatex at the first error. Off = push through and collect every diagnostic in one pass (Tectonic always halts)."
          checked={editorSettings().stopOnFirstError}
          onChange={(v) => update("stopOnFirstError", v)}
        />
        <ToggleRow
          label="Autosave"
          hint="Write changes to disk automatically after an idle pause."
          checked={editorSettings().autosaveEnabled}
          onChange={(v) => update("autosaveEnabled", v)}
        />
        <Row
          label="Autosave delay"
          hint="Idle time before changes are saved (crash-recovery snapshot when autosave is off)."
        >
          <SelectStub
            value={`${editorSettings().autosaveDelayMs} ms`}
            options={[300, 500, 1000, 2000].map((n) => ({
              value: n,
              label: `${n} ms`,
            }))}
            onChange={(v) => update("autosaveDelayMs", Number(v))}
          />
        </Row>
      </Card>

      <Card
        title="File history"
        subtitle="Every save keeps a local version of the file (at most one per five minutes), restorable from the editor's History tab. On this device only."
      >
        <div class="px-5 py-4">
          <Slider
            label="Versions kept per file"
            value={historyMaxVersions()}
            onChange={setHistoryMaxVersions}
            min={10}
            max={200}
            step={5}
          />
        </div>
      </Card>

      <Card title="Editing" subtitle="Behaviour of the source pane.">
        <Row label="Font size">
          <SelectStub
            value={`${editorSettings().fontSize} px`}
            options={[10, 11, 12, 13, 14, 15, 16, 18, 20].map((n) => ({
              value: n,
              label: `${n} px`,
            }))}
            onChange={(v) => update("fontSize", Number(v))}
          />
        </Row>
        <ToggleRow
          label="Soft wrap long lines"
          checked={editorSettings().lineWrap}
          onChange={(v) => update("lineWrap", v)}
        />
        <Row label="Line height">
          <SelectStub
            value={editorSettings().lineHeight}
            options={(["compact", "normal", "relaxed"] as const).map((m) => ({
              value: m,
              label: m,
            }))}
            onChange={(v) => update("lineHeight", v as LineHeightMode)}
          />
        </Row>
        <Row label="Tab size" hint="Indent width in spaces.">
          <SelectStub
            value={`${editorSettings().tabSize}`}
            options={[2, 4, 8].map((n) => ({ value: n, label: `${n}` }))}
            onChange={(v) => update("tabSize", Number(v))}
          />
        </Row>
        <ToggleRow
          label="Line numbers"
          checked={editorSettings().lineNumbers}
          onChange={(v) => update("lineNumbers", v)}
        />
        <ToggleRow
          label="Highlight active line"
          checked={editorSettings().highlightActiveLine}
          onChange={(v) => update("highlightActiveLine", v)}
        />
        <ToggleRow
          label="Autocomplete"
          hint="Offers snippets while you type, and expands their triggers with Tab. Off or on, \ref and \cite keys and language servers keep completing."
          checked={editorSettings().autocomplete}
          onChange={(v) => update("autocomplete", v)}
        />
        <ToggleRow
          label="Bracket matching"
          hint="Highlight the matching bracket at the cursor, and the matching \begin or \end in LaTeX."
          checked={editorSettings().bracketMatching}
          onChange={(v) => update("bracketMatching", v)}
        />
        <ToggleRow
          label="Auto-close brackets"
          hint="Insert the closing bracket or quote. In LaTeX, \begin{name} also gets its \end{name}, and renaming one renames the other."
          checked={editorSettings().autoCloseBrackets}
          onChange={(v) => update("autoCloseBrackets", v)}
        />
        <ToggleRow
          label="Math preview"
          hint="Show the formula at the cursor, or under the pointer, as it will be typeset. LaTeX only."
          checked={editorSettings().mathPreview}
          onChange={(v) => update("mathPreview", v)}
        />
        <Row
          label="Keybindings"
          hint="Vim or Emacs keys for the source. Emacs keys win over the app's shortcuts there, except over Compile and the command palette, and C-x C-s saves."
        >
          <SelectStub
            value={
              editorSettings().keybindings === "none"
                ? "None"
                : editorSettings().keybindings === "vim"
                  ? "Vim"
                  : "Emacs"
            }
            options={[
              { value: "none", label: "None" },
              { value: "vim", label: "Vim" },
              { value: "emacs", label: "Emacs" },
            ]}
            onChange={(v) => update("keybindings", v as EditorKeybindings)}
          />
        </Row>
        <ToggleRow
          label="Visual editing for LaTeX"
          hint={withShortcut("Edit .tex files as a formatted document; markup stays hidden", "core.toggleVisualMode") + "."}
          checked={editorSettings().visualModeLatex}
          onChange={(v) => update("visualModeLatex", v)}
        />
        <ToggleRow
          label="Spelling and grammar"
          hint="Dictionaries and languages are under Integrations, Spelling and grammar."
          checked={integrationsSettings().grammar.enabled}
          onChange={(v) =>
            setIntegrationsSettings((prev) => ({
              ...prev,
              grammar: { ...prev.grammar, enabled: v },
            }))
          }
        />
      </Card>

      <Card title="PDF preview" subtitle="How the compiled output is displayed.">
        <Row label="Default zoom" hint="Zoom level the preview opens at.">
          <SelectStub
            value={zoomLabel(editorSettings().pdfDefaultZoom)}
            options={DEFAULT_ZOOMS.map((zoom) => ({ value: zoom, label: zoomLabel(zoom) }))}
            onChange={(v) => update("pdfDefaultZoom", v as ZoomMode)}
          />
        </Row>
        <ToggleRow
          label="Invert on dark themes"
          hint="Flip the white page to dark for night reading (only while a dark theme is active)."
          checked={editorSettings().pdfInvertDark}
          onChange={(v) => update("pdfInvertDark", v)}
        />
      </Card>
    </div>
  );
};

const DEFAULT_ZOOMS: ZoomMode[] = ["fit-width", "fit-page", 80, 90, 100, 125, 150];
