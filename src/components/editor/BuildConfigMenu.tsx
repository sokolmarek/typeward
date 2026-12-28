import { Check, Eraser, Settings2 } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createResource } from "solid-js";
import type { Project, ProjectBuild } from "~/adapters/types";
import type { BuildRecipe } from "~/adapters/latex/build-config";
import { effectiveBuild } from "~/adapters/latex/build-config";
import { ensureShellEscapeTrust } from "~/adapters/latex/LatexAdapter";
import { Switch } from "~/components/forms/Switch";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { handleListboxKeydown } from "~/lib/listbox-nav";
import { notifyError, notifySuccess } from "~/lib/toast";
import { project, updateProject } from "~/stores/editor-store";
import { touchAffordances } from "~/stores/viewport-store";

type OverrideEngine = NonNullable<ProjectBuild["engine"]>;

export const ENGINE_LABEL: Record<string, string> = {
  pdflatex: "pdfLaTeX",
  xelatex: "XeLaTeX",
  lualatex: "LuaLaTeX",
  tectonic: "Tectonic",
  "texlive-wasm": "Built-in pdfLaTeX",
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

// A write replaces the whole build block, so the next change has to start from
// what the one before it left. The menu and the dialog share the line. It hands
// that on, because the store no longer has it once another project is open.
let writes: Promise<Project | null> = Promise.resolve(null);

async function writeBuild(
  next: (build: ProjectBuild) => ProjectBuild | null,
  failed: string,
): Promise<void> {
  const asked = project();
  if (!asked) return;
  const write = writes.then(async (left) => {
    const p = [project(), left].find((q) => q?.rootPath === asked.rootPath) ?? asked;
    try {
      const written = await ipc.setProjectBuild(p.rootPath, next(p.build ?? {}));
      updateProject(written);
      return written;
    } catch (e) {
      notifyError(failed, describeIpcError(e));
      return left;
    }
  });
  writes = write;
  await write;
  // With nobody waiting, the next change starts from the store.
  if (writes === write) writes = Promise.resolve(null);
}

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

  const patch = (change: Partial<ProjectBuild>) =>
    writeBuild((build) => ({ ...build, ...change }), "Couldn't update build settings");

  const reset = () => writeBuild(() => null, "Couldn't reset build settings");

  const onToggleShellEscape = async (on: boolean) => {
    const asked = project()?.rootPath;
    await patch({ shellEscape: on });
    const p = project();
    // Prompt for the machine-level grant the moment it's turned on, so the
    // first compile isn't surprising. Toggling off just clears the flag. A
    // project that was opened in the meantime is not the one to ask about.
    if (on && p && p.rootPath === asked) {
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

/** What a tablet has in place of the engine and recipe lists: one engine, which
 *  makes the bibliography and the index by itself. */
export const TabletEngineNote: Component = () => {
  const asksFor = () => project()?.build?.engine;
  return (
    <p class="text-xs leading-relaxed text-fg-3">
      <Show when={asksFor() === "xelatex" || asksFor() === "lualatex"}>
        This project is set to {ENGINE_LABEL[asksFor()!]}, which does not run on
        tablets yet.{" "}
      </Show>
      Tablets compile with the pdfLaTeX that is built into the app. It makes the
      bibliography and the index when the document needs them.
    </p>
  );
};

interface BuildConfigMenuProps {
  /** Which way the popover expands from its trigger. */
  direction: "up" | "down";
  /**
   * Span the trigger's full width (left-0 right-0) instead of the fixed
   * 248px panel. Only for full-width triggers like the sidebar EnginePill;
   * the status bar's tiny pill keeps the fixed width.
   */
  matchTriggerWidth?: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
}

/**
 * Popover body for a LaTeX project's per-project build config: engine list,
 * curated recipe list (hidden for engines that run their own bib passes), the
 * four flag toggles, and a footer. Extracted so the status-bar `BuildMenu` and
 * the sidebar engine pill share one implementation; each owns its own trigger,
 * open state, and dismiss.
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

  // Tectonic runs its own bibliography passes, so a curated recipe would be
  // ignored — hide it and say so instead.
  const recipeApplies = () => eff()?.engine !== "tectonic";
  const onTablet = () => eff()?.engine === "texlive-wasm";

  const doReset = async () => {
    await reset();
    props.onClose();
  };

  // Stale-aux recovery: delete regenerable build artifacts, keep the PDF.
  const doClean = async () => {
    const p = project();
    if (!p) return;
    try {
      const removed = await ipc.compileClean(p);
      if (onTablet()) {
        const { forgetGeneratedFiles } = await import(
          "~/providers/compile/texlive-wasm-provider"
        );
        forgetGeneratedFiles();
      }
      notifySuccess(
        "Auxiliary files cleaned",
        removed === 0
          ? "Nothing to remove. The build directory was already clean."
          : `Removed ${removed} build ${removed === 1 ? "file" : "files"}. Compile again for a fresh build.`,
      );
    } catch (e) {
      notifyError("Couldn't clean build files", describeIpcError(e));
    }
    props.onClose();
  };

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
      class={`glass absolute z-50 rounded-lg py-1.5 font-sans ${
        props.matchTriggerWidth ? "left-0 right-0" : "left-0 w-[248px]"
      } ${props.direction === "up" ? "bottom-full mb-1" : "top-full mt-1"}`}
      style={{ background: "var(--color-popover-bg)" }}
    >
      <Show when={eff()}>
        <Show
          when={!onTablet()}
          fallback={<div class="px-3 py-1"><TabletEngineNote /></div>}
        >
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
                    class="flex h-7 w-full items-center px-3 text-left text-sm hover:bg-[var(--color-control-fill)]"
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
                      class="flex h-7 w-full items-center px-3 text-left text-sm hover:bg-[var(--color-control-fill)]"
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
        </Show>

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
          label="Compile after autosave"
          checked={eff()!.autoCompile}
          onChange={(v) => void patch({ autoCompile: v })}
        />

        <div class="mt-1 flex flex-wrap items-center justify-between whitespace-nowrap border-t border-glass-stroke px-3 pt-1.5">
          <button
            type="button"
            onClick={() => void doClean()}
            title="Delete aux/bbl/log build artifacts. Fixes builds wedged by stale auxiliary files (e.g. after changing the bibliography setup)"
            class="lift flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
            classList={{ "min-h-11": touchAffordances() }}
          >
            <Eraser size={11} />
            Clean auxiliary files
          </button>
          <button
            type="button"
            onClick={() => {
              props.onClose();
              props.onOpenSettings();
            }}
            title="Project settings"
            class="lift flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
            classList={{ "min-h-11": touchAffordances() }}
          >
            <Settings2 size={11} />
            Project settings…
          </button>
        </div>
        <div class="flex items-center justify-start px-3 pb-0.5 pt-1">
          <button
            type="button"
            onClick={() => void doReset()}
            class="text-xs text-fg-3 hover:text-fg-1"
            classList={{ "min-h-11": touchAffordances() }}
          >
            Reset to global defaults
          </button>
        </div>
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
  <div
    class="flex items-center gap-2 px-3 py-1.5"
    classList={{ "min-h-11": touchAffordances() }}
  >
    <div class="min-w-0 flex-1">
      <div class="text-sm text-fg-1">{props.label}</div>
      <Show when={props.hint}>
        <div class="text-[10px] leading-tight text-fg-3">{props.hint}</div>
      </Show>
    </div>
    <Switch aria-label={props.label} checked={props.checked} onChange={props.onChange} />
  </div>
);
