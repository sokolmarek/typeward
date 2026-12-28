import { Check, Eraser, RotateCcw, Settings2 } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createResource } from "solid-js";
import type { ProjectBuild } from "~/adapters/types";
import type { BuildRecipe } from "~/adapters/latex/build-config";
import { effectiveBuild } from "~/adapters/latex/build-config";
import { ensureShellEscapeTrust } from "~/adapters/latex/LatexAdapter";
import { cleanAuxiliaryFiles } from "~/commands/actions";
import { Switch } from "~/components/forms/Switch";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { handleListboxKeydown } from "~/lib/listbox-nav";
import { notifyError } from "~/lib/toast";
import { project, updateProject } from "~/stores/editor-store";
import { touchAffordances } from "~/stores/viewport-store";

type OverrideEngine = NonNullable<ProjectBuild["engine"]>;

export const ENGINE_LABEL: Record<string, string> = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
  tectonic: "Tectonic",
  "texlive-wasm": "TeX Live (WASM)",
};

export const ENGINES: { id: OverrideEngine; label: string }[] = [
  { id: "pdflatex", label: "pdfLaTeX" },
  { id: "xelatex", label: "XeLaTeX" },
  { id: "lualatex", label: "LuaLaTeX" },
  { id: "tectonic", label: "Tectonic" },
];

export const RECIPES: { id: BuildRecipe; label: string; hint: string }[] = [
  {
    id: "latexmk",
    label: "Latexmk (auto)",
    hint: "Automatic bibliography and rerun passes",
  },
  {
    id: "engine-only",
    label: "Engine only (×2)",
    hint: "Two engine passes, no bibliography",
  },
  {
    id: "engine-bibtex",
    label: "Engine + BibTeX",
    hint: "BibTeX between passes (classic .bib)",
  },
  {
    id: "engine-biber",
    label: "Engine + Biber",
    hint: "Biber between passes (biblatex)",
  },
];

/**
 * Per-project build patch + trust logic, shared by the popover menu and the
 * project-settings dialog so both write project.json identically (mirroring
 * `set_project_deadline`) and the store update keeps the pill/menu/dialog in
 * sync. `active` gates the shell-escape trust probe to when the surface is open.
 */
export function usePerProjectBuild(active: () => boolean) {
  const eff = () => {
    const p = project();
    return p ? effectiveBuild(p) : null;
  };

  const [trust, { refetch: refetchTrust }] = createResource(
    () => (active() ? project()?.rootPath : undefined),
    (root) => ipc.trustGet(root, "shell-escape").catch(() => null),
  );

  // latexmk runs a project's own latexmkrc as code, so one is ignored until the
  // user allows it here. Resolves to null, and shows nothing, for the usual
  // project without one and for builds that do not go through latexmk.
  const [rcTrust, { refetch: refetchRcTrust }] = createResource(
    () => {
      const p = project();
      const e = eff();
      const usesLatexmk =
        e?.recipe === "latexmk" && e.engine !== "tectonic" && e.engine !== "texlive-wasm";
      return active() && p?.format === "latex" && usesLatexmk ? p : undefined;
    },
    async (p) => {
      try {
        if ((await ipc.listProjectLatexmkrc(p)).length === 0) return null;
        return (await ipc.trustGet(p.rootPath, "latexmkrc")) ?? "unset";
      } catch {
        return null;
      }
    },
  );

  const patch = async (change: Partial<ProjectBuild>) => {
    const p = project();
    if (!p) return;
    const next: ProjectBuild = { ...(p.build ?? {}), ...change };
    try {
      const updated = await ipc.setProjectBuild(p.rootPath, next);
      updateProject(updated);
    } catch (e) {
      notifyError("Couldn't update build settings", describeIpcError(e));
    }
  };

  const reset = async () => {
    const p = project();
    if (!p) return;
    try {
      const updated = await ipc.setProjectBuild(p.rootPath, null);
      updateProject(updated);
    } catch (e) {
      notifyError("Couldn't reset build settings", describeIpcError(e));
    }
  };

  const onToggleShellEscape = async (on: boolean) => {
    await patch({ shellEscape: on });
    const p = project();
    // Prompt for the machine-level grant the moment it's turned on, so the
    // first compile isn't surprising. Toggling off just clears the flag.
    if (on && p) {
      await ensureShellEscapeTrust(p);
      void refetchTrust();
    }
  };

  // A stored denial makes ensureShellEscapeTrust return early forever — this
  // is the one UI path that clears it (grants are untouched) and re-prompts.
  const reapproveShellEscape = async () => {
    const p = project();
    if (!p) return;
    try {
      await ipc.trustClearDenial(p.rootPath, "shell-escape");
    } catch (e) {
      notifyError("Couldn't clear the shell-escape block", describeIpcError(e));
      return;
    }
    await ensureShellEscapeTrust(p);
    void refetchTrust();
  };

  const onToggleLatexmkrc = async (on: boolean) => {
    const p = project();
    if (!p) return;
    try {
      // The user is asking for it right now, so an earlier refusal must not
      // answer for them.
      if (on) await ipc.trustClearDenial(p.rootPath, "latexmkrc");
      await ipc.trustSet(p.rootPath, "latexmkrc", on ? "granted" : "denied");
    } catch (e) {
      notifyError("Couldn't change the latexmkrc approval", describeIpcError(e));
    }
    void refetchRcTrust();
  };

  return {
    eff,
    trust,
    rcTrust,
    patch,
    reset,
    onToggleShellEscape,
    reapproveShellEscape,
    onToggleLatexmkrc,
  };
}

/** What the "Project latexmkrc" row says for each stored decision. */
export const latexmkrcHint = (trust: string): string =>
  trust === "granted"
    ? "latexmk runs the code in this project's latexmkrc"
    : trust === "denied"
      ? "Blocked on this machine. Turn on to be asked again"
      : trust === "changed"
        ? "Changed since you allowed it. Read it, then turn on again"
        : "Not used, because it can run programs (needs approval)";

interface BuildConfigMenuProps {
  onClose: () => void;
  onOpenSettings: () => void;
}

/**
 * Popover body for a LaTeX project's per-project build config: engine list,
 * curated recipe list (hidden for engines that run their own bib passes), the
 * flag toggles, and what can be done about the build. `BuildMenu` in the status
 * bar owns the trigger, the open state and the dismissal.
 */
export const BuildConfigMenu: Component<BuildConfigMenuProps> = (props) => {
  let panelRef: HTMLDivElement | undefined;
  const {
    eff,
    trust,
    rcTrust,
    patch,
    reset,
    onToggleShellEscape,
    reapproveShellEscape,
    onToggleLatexmkrc,
  } = usePerProjectBuild(() => true);

  // Tectonic and the WASM engine run their own bibliography passes, so a curated
  // recipe would be ignored — hide it and say so instead.
  const recipeApplies = () => {
    const e = eff()?.engine;
    return e !== undefined && e !== "tectonic" && e !== "texlive-wasm";
  };

  const doReset = async () => {
    await reset();
    props.onClose();
  };

  const doClean = async () => {
    await cleanAuxiliaryFiles();
    props.onClose();
  };
  const row = () =>
    `flex w-full items-center gap-2 px-3 text-left text-sm hover:bg-[var(--color-control-fill)] ${
      touchAffordances() ? "h-11" : "h-7"
    }`;

  // The panel mixes two single-select listboxes (engine, recipe) with
  // interactive Switch rows and footer buttons, so the root is a plain labeled
  // group — a listbox root would nest interactive controls inside option
  // semantics. handleListboxKeydown still roves the option rows (they live in
  // the sub-listboxes) and closes on Escape.
  return (
    <div
      ref={panelRef}
      role="group"
      aria-label="Build configuration"
      tabindex={-1}
      onKeyDown={(e) => handleListboxKeydown(e, panelRef, props.onClose)}
      class="glass scroll absolute bottom-full left-0 z-50 mb-1 max-h-[calc(100dvh-140px)] w-[264px] overflow-y-auto whitespace-normal rounded-lg py-1.5"
      style={{ background: "var(--color-popover-bg)" }}
    >
      <Show when={eff()}>
        <div class="label-xs px-3 py-1 text-fg-3">Engine</div>
        <div role="listbox" aria-label="Engine">
          <For each={ENGINES}>
            {(en) => {
              const activeEngine = () => eff()!.engine === en.id;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={activeEngine()}
                  tabindex={-1}
                  onClick={() => void patch({ engine: en.id })}
                  class={row()}
                >
                  <span class={activeEngine() ? "font-medium text-fg-1" : "text-fg-2"}>
                    {en.label}
                  </span>
                  <Show when={activeEngine()}>
                    <Check size={12} class="ml-auto" style={{ color: "var(--color-accent-1)" }} />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>

        <div class="my-1.5 border-t border-glass-stroke" />

        <Show
          when={recipeApplies()}
          fallback={
            <div class="px-3 py-1 text-[10px] leading-tight text-fg-3">
              {ENGINE_LABEL[eff()!.engine] ?? eff()!.engine} runs its own
              bibliography passes, so the recipe is ignored.
            </div>
          }
        >
          <div class="label-xs px-3 py-1 text-fg-3">Recipe</div>
          <div role="listbox" aria-label="Recipe">
            <For each={RECIPES}>
              {(rc) => {
                const activeRecipe = () => eff()!.recipe === rc.id;
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={activeRecipe()}
                    tabindex={-1}
                    onClick={() => void patch({ recipe: rc.id })}
                    title={rc.hint}
                    class={row()}
                  >
                    <span class={activeRecipe() ? "font-medium text-fg-1" : "text-fg-2"}>
                      {rc.label}
                    </span>
                    <Show when={activeRecipe()}>
                      <Check size={12} class="ml-auto" style={{ color: "var(--color-accent-1)" }} />
                    </Show>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <div class="my-1.5 border-t border-glass-stroke" />

        <BuildToggle
          label="Shell-escape"
          hint={
            <Show
              when={trust() === "denied"}
              fallback={<>Lets the document run programs (needs approval)</>}
            >
              <button
                type="button"
                onClick={() => void reapproveShellEscape()}
                class="text-left underline decoration-dotted underline-offset-2 hover:text-fg-1"
              >
                Blocked on this machine. Re-approve…
              </button>
            </Show>
          }
          checked={eff()!.shellEscape}
          onChange={(v) => void onToggleShellEscape(v)}
        />
        <Show when={rcTrust()}>
          {(state) => (
            <BuildToggle
              label="Project latexmkrc"
              hint={latexmkrcHint(state())}
              checked={state() === "granted"}
              onChange={(v) => void onToggleLatexmkrc(v)}
            />
          )}
        </Show>
        <BuildToggle
          label="SyncTeX"
          hint="Forward/inverse search between source and PDF"
          checked={eff()!.synctex}
          onChange={(v) => void patch({ synctex: v })}
        />
        <BuildToggle
          label="Stop on first error"
          hint="Halt at the first error instead of collecting all"
          checked={eff()!.stopOnFirstError}
          onChange={(v) => void patch({ stopOnFirstError: v })}
        />
        <BuildToggle
          label="Auto-compile on save"
          checked={eff()!.autoCompile}
          onChange={(v) => void patch({ autoCompile: v })}
        />

        <div class="my-1.5 border-t border-glass-stroke" />

        <button
          type="button"
          onClick={() => void doClean()}
          title="Delete aux/bbl/log build artifacts. Fixes builds wedged by stale auxiliary files (e.g. after changing the bibliography setup)"
          class={`${row()} text-fg-2`}
        >
          <Eraser size={12} class="text-fg-3" />
          Clean auxiliary files
        </button>
        <button type="button" onClick={() => void doReset()} class={`${row()} text-fg-2`}>
          <RotateCcw size={12} class="text-fg-3" />
          Reset to global defaults
        </button>
        <button
          type="button"
          onClick={() => {
            props.onClose();
            props.onOpenSettings();
          }}
          class={`${row()} text-fg-2`}
        >
          <Settings2 size={12} class="text-fg-3" />
          Project settings…
        </button>
      </Show>
    </div>
  );
};

const BuildToggle: Component<{
  label: string;
  hint?: JSX.Element;
  checked: boolean;
  onChange: (v: boolean) => void;
}> = (props) => (
  <div class={`flex items-center gap-2 px-3 ${touchAffordances() ? "min-h-11 py-2" : "py-1.5"}`}>
    <div class="min-w-0 flex-1">
      <div class="text-sm text-fg-1">{props.label}</div>
      <Show when={props.hint}>
        <div class="text-[10px] leading-tight text-fg-3">{props.hint}</div>
      </Show>
    </div>
    <Switch aria-label={props.label} checked={props.checked} onChange={props.onChange} />
  </div>
);
