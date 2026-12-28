import { readDir, type DirEntry } from "@tauri-apps/plugin-fs";
import { Check, FileText, RotateCcw } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Show, createMemo, createResource, createSignal, onMount } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { Switch } from "~/components/forms/Switch";
import {
  ENGINES,
  RECIPES,
  ShellEscapeHint,
  TabletEngineNote,
  latexmkrcHint,
  usePerProjectBuild,
} from "~/components/editor/BuildConfigMenu";
import { MissingDictionary } from "~/components/editor/MissingDictionary";
import { t, tr } from "~/i18n";
import { compare } from "~/i18n/format";
import * as ipc from "~/ipc";
import { describeIpcError } from "~/lib/errors";
import { notifyError } from "~/lib/toast";
import { languagesChanged } from "~/lib/grammar/issues";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import {
  dictionaries,
  hasDictionary,
  isEnglish,
  languageName,
  languageNames,
  refreshDictionaries,
} from "~/stores/dictionary-store";
import { project, updateProject } from "~/stores/editor-store";
import { grammarReports } from "~/stores/grammar-store";
import { integrationsSettings } from "~/stores/settings-store";
import { fsVersion } from "~/stores/watcher-store";

// Module-scope open signal so the sidebar gear, the pill's BuildConfigMenu
// footer, and the status-bar menu can all raise the single mounted dialog
// without prop-drilling (mirrors the requestNewProject / requestSaveTemplate
// intent-signal pattern).
const [open, setOpen] = createSignal(false);
export const openProjectSettings = () => setOpen(true);

const SKIP_DIRS = new Set(["build", "out", "dist", "node_modules"]);

function joinPath(parent: string, name: string): string {
  if (parent.endsWith("/") || parent.endsWith("\\")) return parent + name;
  return parent.includes("\\") ? `${parent}\\${name}` : `${parent}/${name}`;
}

/**
 * Depth-first walk of the project tree collecting root-file candidates (files
 * whose extension matches the project format). Mirrors FileTree's reader but
 * flattens to relative paths, skips dot-dirs (`.git`/`.typeward`) and build
 * clutter, and caps the result so a pathological tree can't stall the picker.
 */
async function collectSourceFiles(
  root: string,
  ext: string,
  cap = 500,
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (absDir: string, relDir: string): Promise<void> => {
    if (out.length >= cap) return;
    let entries: DirEntry[];
    try {
      entries = await readDir(absDir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= cap) return;
      const name = e.name;
      if (name.startsWith(".")) continue;
      if (e.isDirectory) {
        if (SKIP_DIRS.has(name)) continue;
        await walk(joinPath(absDir, name), relDir ? `${relDir}/${name}` : name);
      } else if (name.toLowerCase().endsWith(ext)) {
        out.push(relDir ? `${relDir}/${name}` : name);
      }
    }
  };
  await walk(root, "");
  return out.sort(compare);
}

/**
 * Per-project settings dialog. Mounted once in the shell behind the module
 * open signal. Owns the main-file picker and the languages
 * (both formats) and, for LaTeX, the build section (recipe / engine / flags).
 * The latter shares `usePerProjectBuild` with `BuildConfigMenu` so a change here
 * is reflected in the pill and the status-bar menu instantly.
 */
export const ProjectSettingsDialog: Component = () => {
  const ext = () => (project()?.format === "typst" ? ".typ" : ".tex");

  const [files] = createResource(
    () => {
      const p = project();
      if (!open() || !p) return null;
      // Re-walk when the file tree changes so a just-created/renamed file shows.
      fsVersion();
      return { root: p.rootPath, ext: ext() };
    },
    (key) => collectSourceFiles(key.root, key.ext),
    { initialValue: [] },
  );

  const {
    eff,
    patch,
    reset,
    trust,
    rcTrust,
    onToggleShellEscape,
    reapproveShellEscape,
    onToggleLatexmkrc,
  } = usePerProjectBuild(open);

  const recipeApplies = () => eff()?.engine !== "tectonic";
  const onTablet = () => eff()?.engine === "texlive-wasm";

  const pickRoot = async (rel: string) => {
    const p = project();
    if (!p || p.rootFile === rel) return;
    try {
      const updated = await ipc.setProjectRootFile(p.rootPath, rel);
      updateProject(updated);
    } catch (e) {
      notifyError(t("Couldn't set main file"), describeIpcError(e));
      recordError("project-settings", `setting main file ${rel} failed`, e);
    }
  };

  return (
    <Dialog
      open={open()}
      onOpenChange={setOpen}
      title={t("Project settings")}
      widthClass="w-[520px]"
    >
      <div class="space-y-5">
        <section>
          <h3 class="label-xs text-fg-3">{t("Main file")}</h3>
          <p class="mt-0.5 text-xs text-fg-3">
            {t("The entry file the compiler builds.")}
          </p>
          <div class="glass-inset mt-2 max-h-56 overflow-auto scroll rounded-lg p-1">
            <Show
              when={files().length > 0}
              fallback={
                <div class="px-2 py-3 text-center text-xs text-fg-3">
                  {t("No {extension} files found in this project.", { extension: ext() })}
                </div>
              }
            >
              <For each={files()}>
                {(rel) => {
                  const isRoot = () => project()?.rootFile === rel;
                  return (
                    <button
                      type="button"
                      onClick={() => inBackground(pickRoot(rel))}
                      class={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm ${
                        isRoot()
                          ? "bg-[var(--color-control-fill)] text-fg-1"
                          : "text-fg-2 hover:bg-[var(--color-control-fill)]"
                      }`}
                    >
                      <FileText size={13} class="flex-shrink-0 opacity-70" />
                      <span class="mono min-w-0 flex-1 truncate">{rel}</span>
                      <Show when={isRoot()}>
                        <Check
                          size={13}
                          class="flex-shrink-0"
                          style={{ color: "var(--color-accent-1)" }}
                        />
                      </Show>
                    </button>
                  );
                }}
              </For>
            </Show>
          </div>
        </section>

        <LanguagesSection />

        <Show when={project()?.format === "latex" && eff()}>
          <section>
            <div class="flex items-center justify-between">
              <h3 class="label-xs text-fg-3">{t("Build")}</h3>
              <button
                type="button"
                onClick={() => inBackground(reset())}
                class="lift -my-0.5 flex items-center gap-1 rounded px-1.5 py-1 text-xs text-fg-3 hover:bg-[var(--color-control-fill)] hover:text-fg-1"
              >
                <RotateCcw size={11} />
                {t("Reset to global defaults")}
              </button>
            </div>

            <Show
              when={!onTablet()}
              fallback={<div class="mt-2"><TabletEngineNote /></div>}
            >
              <div class="mt-2 space-y-1.5">
                <div class="label-xs text-fg-3">{t("Engine")}</div>
                <div class="flex flex-wrap gap-1.5">
                  <For each={ENGINES}>
                    {(en) => {
                      const activeEngine = () => eff()!.engine === en.id;
                      return (
                        <Chip
                          label={en.label}
                          pressed={activeEngine()}
                          onClick={() => inBackground(patch({ engine: en.id }))}
                        />
                      );
                    }}
                  </For>
                </div>
              </div>

              <div class="mt-3 space-y-1.5">
                <div class="label-xs text-fg-3">{t("Recipe")}</div>
                <Show
                  when={recipeApplies()}
                  fallback={
                    <p class="text-xs text-fg-3">
                      {t("This engine runs its own bibliography passes, so the recipe is ignored.")}
                    </p>
                  }
                >
                  <div class="space-y-1.5">
                    <For each={RECIPES}>
                      {(rc) => {
                        const activeRecipe = () => eff()!.recipe === rc.id;
                        return (
                          <button
                            type="button"
                            onClick={() => inBackground(patch({ recipe: rc.id }))}
                            aria-pressed={activeRecipe()}
                            class="glass-soft flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left hover:bg-[var(--color-control-fill)]"
                            style={
                              activeRecipe()
                                ? { "box-shadow": "inset 0 0 0 1px var(--color-accent-1)" }
                                : undefined
                            }
                          >
                            <div class="min-w-0 flex-1">
                              <div class="text-sm font-medium text-fg-1">{tr(rc.label)}</div>
                              <div class="text-xs text-fg-3">{tr(rc.hint)}</div>
                            </div>
                            <Show when={activeRecipe()}>
                              <Check
                                size={14}
                                class="mt-0.5 flex-shrink-0"
                                style={{ color: "var(--color-accent-1)" }}
                              />
                            </Show>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </Show>
              </div>
            </Show>

            <div class="mt-3 space-y-0.5">
              <Show when={!onTablet()}>
                <DialogToggle
                  label={t("Shell-escape")}
                  hint={
                    <ShellEscapeHint trust={trust()} onReapprove={reapproveShellEscape} />
                  }
                  checked={eff()!.shellEscape}
                  onChange={(v) => inBackground(onToggleShellEscape(v))}
                />
              </Show>
              <Show when={rcTrust()}>
                {(state) => (
                  <DialogToggle
                    label={t("Project latexmkrc")}
                    hint={latexmkrcHint(state())}
                    checked={state() === "granted"}
                    onChange={(v) => inBackground(onToggleLatexmkrc(v))}
                  />
                )}
              </Show>
              <DialogToggle
                label="SyncTeX"
                hint={t("Forward/inverse search between source and PDF")}
                checked={eff()!.synctex}
                onChange={(v) => inBackground(patch({ synctex: v }))}
              />
              <DialogToggle
                label={t("Stop on first error")}
                hint={t("Halt at the first error instead of collecting all")}
                checked={eff()!.stopOnFirstError}
                onChange={(v) => inBackground(patch({ stopOnFirstError: v }))}
              />
              <DialogToggle
                label={t("Compile after autosave")}
                checked={eff()!.autoCompile}
                onChange={(v) => inBackground(patch({ autoCompile: v }))}
              />
            </div>
          </section>
        </Show>
      </div>
    </Dialog>
  );
};

const MAX_LANGUAGES = 8;

/** Which languages spelling is checked in: read from the main file, or chosen. */
const LanguagesSection: Component = () => {
  onMount(() => inBackground(refreshDictionaries()));

  const chosen = () => project()?.languages ?? [];
  const detected = createMemo(() => {
    // Every report has the languages of the whole project.
    const [report] = grammarReports().values();
    return chosen().length === 0 ? (report?.languages ?? []) : [];
  });
  // Dozens are on offer, and most people write in two or three.
  const [all, setAll] = createSignal(false);
  const choices = createMemo(() => {
    const tags = new Set(["en", ...chosen(), ...detected()]);
    for (const { id, installed } of dictionaries()) {
      if (!isEnglish(id) && (all() || installed)) tags.add(id);
    }
    return [...tags].sort((a, b) => compare(languageName(a), languageName(b)));
  });

  const choose = async (languages: string[]) => {
    const p = project();
    if (!p) return;
    try {
      updateProject(await ipc.setProjectLanguages(p.rootPath, languages));
      languagesChanged();
    } catch (e) {
      notifyError(t("Couldn't set the languages"), describeIpcError(e));
    }
  };

  const toggle = (tag: string) =>
    choose(
      chosen().includes(tag) ? chosen().filter((t) => t !== tag) : [...chosen(), tag],
    );

  return (
    <section>
      <h3 class="label-xs text-fg-3">{t("Languages")}</h3>
      <p class="mt-0.5 text-xs text-fg-3">
        {t(
          "Spelling is checked in these languages. With several, a word is right if any of them knows it.",
        )}
        <Show when={!integrationsSettings().grammar.enabled}>
          {" "}
          {t("The check is off now: turn it on in Settings, under Spelling and grammar.")}
        </Show>
      </p>
      <div class="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t("Languages")}>
        <Chip
          label={t("Automatic")}
          pressed={chosen().length === 0}
          onClick={() => inBackground(choose([]))}
        />
        <For each={choices()}>
          {(tag) => (
            <Chip
              label={languageName(tag, "start")}
              pressed={chosen().includes(tag)}
              disabled={chosen().length >= MAX_LANGUAGES && !chosen().includes(tag)}
              onClick={() => inBackground(toggle(tag))}
            />
          )}
        </For>
      </div>
      <Button
        variant="ghost"
        size="sm"
        class="mt-1.5"
        aria-expanded={all()}
        onClick={() => setAll((shown) => !shown)}
      >
        {all() ? t("Fewer languages") : t("More languages")}
      </Button>
      <Show when={chosen().length === 0}>
        <p class="mt-2 text-xs text-fg-3">
          {detected().length > 0
            ? t("Automatic reads the language from the main file: {languages}.", {
                languages: languageNames(detected()),
              })
            : t("Automatic reads the language from the main file.")}
        </p>
      </Show>
      <For each={chosen().filter((tag) => !hasDictionary(tag))}>
        {(tag) => (
          <div class="mt-2">
            <MissingDictionary language={tag} />
          </div>
        )}
      </For>
    </section>
  );
};

const Chip: Component<{
  label: string;
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    onClick={props.onClick}
    disabled={props.disabled}
    aria-pressed={props.pressed}
    class={`rounded-md px-2.5 py-1 text-sm disabled:opacity-[var(--ui-disabled-opacity)] ${
      props.pressed
        ? "bg-[var(--color-control-fill)] font-medium text-fg-1"
        : "text-fg-2 enabled:hover:bg-[var(--color-control-fill)]"
    }`}
    style={
      props.pressed
        ? { "box-shadow": "inset 0 0 0 1px var(--color-accent-1)" }
        : undefined
    }
  >
    {props.label}
  </button>
);

const DialogToggle: Component<{
  label: string;
  hint?: JSX.Element;
  checked: boolean;
  onChange: (v: boolean) => void;
}> = (props) => (
  <div class="flex items-center gap-2 py-1.5">
    <div class="min-w-0 flex-1">
      <div class="text-sm text-fg-1">{props.label}</div>
      <Show when={props.hint}>
        <div class="text-xs leading-tight text-fg-3">{props.hint}</div>
      </Show>
    </div>
    <Switch aria-label={props.label} checked={props.checked} onChange={props.onChange} />
  </div>
);
