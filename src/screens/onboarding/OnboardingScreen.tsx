import { Collapsible } from "@kobalte/core/collapsible";
import { RadioGroup } from "@kobalte/core/radio-group";
import { useNavigate } from "@solidjs/router";
import { ArrowRight, Check, ChevronRight, Info, Loader2, RefreshCw, Shield } from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Match, Show, Switch, createSignal, onMount } from "solid-js";
import type { ProjectFormat } from "~/adapters/types";
import { AmbientBackdrop } from "~/components/layout/AmbientBackdrop";
import { BrandMark } from "~/components/primitives/BrandMark";
import { Button } from "~/components/primitives/Button";
import * as ipc from "~/ipc";
import { dismissBootSplash } from "~/lib/boot-splash";
import {
  compilesTypst,
  latexEngine,
  sampleFormat,
  shortToolVersion,
} from "~/lib/compile-readiness";
import { describeIpcError } from "~/lib/errors";
import { openAppLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { isTauriMobile } from "~/lib/platform";
import { openSample } from "~/lib/sample-project";
import { compileEngine, setCompileEngine, setOnboarded } from "~/stores/settings-store";
import { LanguagePicker } from "~/components/forms/LanguagePicker";
import { type Msg, msg, rich, t, tr } from "~/i18n";

const TEX_LIVE = "https://tug.org/texlive/";
const TECTONIC = "https://tectonic-typesetting.github.io/";

/** What the look for engines found: nothing yet, the engines, or why it failed. */
type Findings = { probe: ipc.EngineProbe } | { error: string } | null;

const OnboardingScreen: Component = () => {
  const navigate = useNavigate();
  const [findings, setFindings] = createSignal<Findings>(null);
  const [chosen, setChosen] = createSignal<ProjectFormat | null>(null);
  /** The way out that was taken. It can have to wait for the check. */
  const [leaving, setLeaving] = createSignal<"library" | "sample" | null>(null);

  const probe = () => {
    const f = findings();
    return f && "probe" in f ? f.probe : null;
  };
  const checking = () => !isTauriMobile() && findings() === null;
  /** Whether it is certain that LaTeX documents do not compile here. */
  const lacksLatex = () => {
    const p = probe();
    return p !== null && latexEngine(p) === null;
  };
  const format = (): ProjectFormat | null =>
    checking() ? null : (chosen() ?? sampleFormat(probe(), compileEngine()));

  const check = async () => {
    setFindings(null);
    try {
      const found = await ipc.detectTex();
      // With neither a TeX nor Tectonic the setting waits for a TeX, which is
      // what the advice on this screen says to install.
      setCompileEngine(latexEngine(found) ?? "system-tex");
      setFindings({ probe: found });
    } catch (e) {
      setFindings({ error: describeIpcError(e) });
    }
    if (lacksLatex()) setChosen(null);
  };
  // A tablet has nothing to look for: its engines come with the app.
  let checked: Promise<void> = Promise.resolve();
  const lookForEngines = () => {
    checked = check();
  };
  onMount(() => {
    dismissBootSplash();
    if (!isTauriMobile()) lookForEngines();
  });

  const toLibrary = async () => {
    setLeaving("library");
    await checked;
    setOnboarded(true);
    navigate("/projects");
  };
  const toSample = async () => {
    setLeaving("sample");
    await checked;
    const opened = await openSample(format()!, (route) => {
      setOnboarded(true);
      navigate(route);
    });
    if (!opened) setLeaving(null);
  };

  return (
    <div class="no-emoji relative h-full w-full overflow-hidden bg-bg-base">
      <AmbientBackdrop />
      <div class="safe-overlay relative z-10 flex h-full items-center justify-center p-8">
        <main
          class="flex max-h-full w-[640px] max-w-full flex-col overflow-hidden rounded-[18px]"
          style={{
            background: "var(--color-popover-bg)",
            border: "1px solid var(--color-glass-stroke)",
            "backdrop-filter": "blur(28px) saturate(140%)",
            "-webkit-backdrop-filter": "blur(28px) saturate(140%)",
            "box-shadow": "var(--shadow-glass-inset), var(--shadow-glass-drop)",
          }}
        >
          <div class="scroll flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-7 pb-6 pt-7">
            <div class="flex items-start gap-4">
              <BrandMark size={44} class="mt-0.5 flex-shrink-0" />
              <div class="min-w-0">
                <h1 class="m-0 text-2xl font-semibold tracking-tight text-fg-1">
                  {t("Welcome to Typeward")}
                </h1>
                <p class="m-0 mt-1.5 text-base leading-relaxed text-fg-2">
                  {isTauriMobile()
                    ? t("An editor for LaTeX and Typst. Your documents are written, compiled and kept on this tablet.")
                    : t("An editor for LaTeX and Typst. Your documents are written, compiled and kept on this computer.")}
                </p>
              </div>
              <LanguagePicker class="ml-auto flex-shrink-0" />
            </div>

            <section
              aria-label={t("What compiles here")}
              class="rounded-xl border border-glass-stroke bg-[var(--color-glass-soft-fill)] p-4"
            >
              <Verdict findings={findings()} onRetry={lookForEngines} />
              <Show when={probe()}>{(found) => <Engines probe={found()} />}</Show>
            </section>

            <SampleChoice
              format={format()}
              onChange={setChosen}
              checking={checking()}
              lacksLatex={lacksLatex()}
              downloads={!isTauriMobile() && compileEngine() === "tectonic"}
            />
          </div>

          <div
            class="flex flex-shrink-0 flex-wrap items-center gap-x-4 gap-y-3 border-t border-glass-stroke px-7 py-4"
            style={{ background: "var(--color-overlay-dim)" }}
          >
            <span class="flex items-center gap-1.5 text-sm text-fg-2">
              <Shield size={13} aria-hidden="true" />
              {t("No account needed")}
            </span>
            <div class="ml-auto flex items-center gap-2">
              <Button
                variant="secondary"
                size="lg"
                loading={leaving() === "library"}
                disabled={leaving() !== null}
                onClick={() => inBackground(toLibrary())}
              >
                {t("Go to the library")}
              </Button>
              <Button
                variant="primary"
                size="lg"
                loading={leaving() === "sample"}
                disabled={leaving() !== null}
                onClick={() => inBackground(toSample())}
                trailingIcon={<ArrowRight size={14} stroke-width={2.2} />}
              >
                {t("Open the sample")}
              </Button>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};

export default OnboardingScreen;

const TextLink: Component<{ url: string; children: JSX.Element }> = (props) => (
  <button
    type="button"
    onClick={() => openAppLink(props.url)}
    class="rounded font-medium text-fg-1 underline underline-offset-2 hover:no-underline"
  >
    {props.children}
  </button>
);

/** Whether the user can start, in one line, and what to install when not. */
const Verdict: Component<{ findings: Findings; onRetry: () => void }> = (props) => {
  const probe = () => (props.findings && "probe" in props.findings ? props.findings.probe : null);
  const failure = () =>
    props.findings && "error" in props.findings ? props.findings.error : null;
  const latex = () => {
    const p = probe();
    return p ? latexEngine(p) : null;
  };
  const checking = () => !isTauriMobile() && props.findings === null;
  const ready = () => isTauriMobile() || latex() !== null;

  return (
    <div class="flex items-start gap-3">
      <span class="mt-0.5 flex-shrink-0" aria-hidden="true">
        <Switch fallback={<Info size={20} class="text-fg-2" />}>
          <Match when={checking()}>
            <Loader2 size={20} class="animate-spin text-fg-2" />
          </Match>
          <Match when={ready()}>
            <Check size={20} stroke-width={2.4} style={{ color: "var(--color-ok)" }} />
          </Match>
        </Switch>
      </span>
      <div class="min-w-0 flex-1">
        <div role="status">
          <h2 class="m-0 text-lg font-semibold tracking-tight text-fg-1">
            <Switch fallback={t("Ready for Typst. LaTeX needs one more thing.")}>
              <Match when={checking()}>{t("Checking what this computer can compile…")}</Match>
              <Match when={ready()}>
                {compilesTypst()
                  ? t("Ready to compile LaTeX and Typst")
                  : t("Ready to compile LaTeX")}
              </Match>
              <Match when={failure()}>{t("Ready for Typst. LaTeX could not be checked.")}</Match>
            </Switch>
          </h2>
        </div>
        <p class="m-0 mt-1 text-sm leading-relaxed text-fg-2">
          <Switch
            fallback={rich(
              "This build comes without a LaTeX engine. Install <a>TeX Live</a> or <b>Tectonic</b>, then check again. If it is not found, restart Typeward. Typst is built in.",
              {
                a: (text) => <TextLink url={TEX_LIVE}>{text}</TextLink>,
                b: (text) => <TextLink url={TECTONIC}>{text}</TextLink>,
              },
            )}
          >
            <Match when={isTauriMobile()}>
              {compilesTypst()
                ? t("Both come with the app. There is nothing to install.")
                : t("It comes with the app. There is nothing to install.")}
            </Match>
            <Match when={checking()}>{t("This takes a few seconds at most.")}</Match>
            <Match when={failure()}>
              {rich("Typst is built in. The search for LaTeX failed: <a>{reason}</a>", {
                a: (text) => <span class="select-text">{text}</span>,
              }, { reason: failure()! })}
            </Match>
            <Match when={latex() === "system-tex"}>
              {t("LaTeX uses the TeX installation on this computer. Typst is built in.")}
            </Match>
            <Match when={latex() === "tectonic"}>
              {probe()!.tectonicBundled
                ? t("LaTeX uses Tectonic, which comes with Typeward.")
                : t("LaTeX uses the Tectonic on this computer.")}{" "}
              {t("It downloads the packages of a document the first time, which needs the internet. Typst is built in and works offline.")}
            </Match>
          </Switch>
        </p>
        <Show when={!checking() && !ready()}>
          <Button
            variant="secondary"
            size="sm"
            class="mt-3"
            onClick={() => props.onRetry()}
            leadingIcon={<RefreshCw size={12} />}
          >
            {t("Check again")}
          </Button>
        </Show>
      </div>
    </div>
  );
};

const ENGINES: Record<string, { label: string; use: Msg }> = {
  pdflatex: { label: "pdfLaTeX", use: msg("Compiles LaTeX, the usual choice") },
  xelatex: { label: "XeLaTeX", use: msg("Compiles LaTeX with the fonts of this computer") },
  lualatex: { label: "LuaLaTeX", use: msg("Compiles LaTeX that contains Lua") },
  latexmk: { label: "latexmk", use: msg("Runs a LaTeX engine as often as it takes") },
  tectonic: { label: "Tectonic", use: msg("Compiles LaTeX without a TeX installation") },
  typst: { label: "Typst", use: msg("Compiles Typst") },
};

/** Everything that was looked for, for those who want to know. */
const Engines: Component<{ probe: ipc.EngineProbe }> = (props) => {
  // The probe also reports pandoc, which no project compiles with.
  const engines = () => props.probe.engines.filter((e) => e.name in ENGINES);
  const status = (e: ipc.TexEngine) => {
    if (!e.installed) return e.name === "typst" ? t("Built in") : t("Not installed");
    // The latexmk of MiKTeX is there without the Perl it needs, for example.
    return e.version === null
      ? t("Does not run")
      : (shortToolVersion(e.version) ?? t("Installed"));
  };
  return (
    <Collapsible class="mt-3 border-t border-glass-stroke pt-2.5">
      <Collapsible.Trigger class="group flex items-center gap-1.5 rounded text-sm font-medium text-fg-2 hover:text-fg-1">
        <ChevronRight
          size={14}
          class="transition-transform group-data-[expanded]:rotate-90"
          aria-hidden="true"
        />
        {t("Details")}
      </Collapsible.Trigger>
      <Collapsible.Content>
        <ul class="m-0 mt-2 list-none p-0">
          <For each={engines()}>
            {(e) => (
              <li class="flex items-baseline gap-3 py-1.5 text-sm">
                <span class="w-[76px] flex-shrink-0 font-medium text-fg-1">
                  {ENGINES[e.name].label}
                </span>
                <span class="min-w-0 text-fg-2">{tr(ENGINES[e.name].use)}</span>
                <span class="ml-auto flex-shrink-0 text-fg-1" title={e.version ?? undefined}>
                  {status(e)}
                </span>
              </li>
            )}
          </For>
        </ul>
        <p class="m-0 mt-2 text-sm leading-relaxed text-fg-2">
          {t("You can change the engine later in Settings → Compile & preview.")}
          <Show when={!props.probe.anyLatexAvailable}>
            {" "}
            {rich("A full TeX installation is available from <a>tug.org</a>.", {
              a: (text) => <TextLink url={TEX_LIVE}>{text}</TextLink>,
            })}
          </Show>
        </p>
      </Collapsible.Content>
    </Collapsible>
  );
};

const SampleChoice: Component<{
  format: ProjectFormat | null;
  onChange: (format: ProjectFormat) => void;
  checking: boolean;
  lacksLatex: boolean;
  /** LaTeX packages come from the internet on the first compile. */
  downloads: boolean;
}> = (props) => {
  const latexNote = () => {
    if (props.checking) return t("Checking…");
    if (props.lacksLatex) return t("Needs a LaTeX engine first");
    return props.downloads
      ? t("Downloads about 40 MB the first time, which can take a minute or two")
      : t("The language of most scientific papers");
  };
  return (
    <RadioGroup
      value={props.format ?? ""}
      onChange={(value) => props.onChange(value as ProjectFormat)}
    >
      <RadioGroup.Label class="text-base font-semibold text-fg-1">
        {t("Start with a sample")}
      </RadioGroup.Label>
      <RadioGroup.Description class="m-0 mt-0.5 text-sm text-fg-2">
        {t("One page with a figure, an equation, a citation and a cross-reference, ready to change.")}
      </RadioGroup.Description>
      <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <SampleOption
          id="latex"
          label="LaTeX"
          note={latexNote()}
          disabled={props.checking || props.lacksLatex}
        />
        <Show when={compilesTypst()}>
          <SampleOption id="typst" label="Typst" note={t("A newer language that compiles at once")} />
        </Show>
      </div>
    </RadioGroup>
  );
};

const SampleOption: Component<{
  id: ProjectFormat;
  label: string;
  note: string;
  disabled?: boolean;
}> = (props) => (
  <RadioGroup.Item
    value={props.id}
    disabled={props.disabled}
    class="relative flex items-start gap-2.5 rounded-lg border border-glass-stroke p-3 hover:bg-[var(--color-control-fill)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--color-focus-ring)] data-[checked]:border-transparent data-[checked]:bg-[var(--color-selection-bg)] data-[checked]:shadow-[0_0_0_1.5px_var(--color-accent-1)] data-[disabled]:pointer-events-none"
  >
    <RadioGroup.ItemInput />
    <RadioGroup.ItemControl class="mt-1 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center rounded-full border border-[var(--color-fg-3)] data-[checked]:border-[var(--color-accent-1)] data-[disabled]:opacity-50">
      <RadioGroup.ItemIndicator class="h-2 w-2 rounded-full bg-[var(--color-accent-1)]" />
    </RadioGroup.ItemControl>
    <div class="min-w-0 flex-1">
      {/* The label covers the card, so that all of it can be clicked. */}
      <RadioGroup.ItemLabel class="block cursor-pointer text-base font-medium text-fg-1 after:absolute after:inset-0">
        {props.label}
      </RadioGroup.ItemLabel>
      <RadioGroup.ItemDescription class="mt-0.5 text-sm leading-snug text-fg-2">
        {props.note}
      </RadioGroup.ItemDescription>
    </div>
  </RadioGroup.Item>
);
