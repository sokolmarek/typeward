import { CheckCircle2, Loader2, SpellCheck, XCircle } from "lucide-solid";
import type { Component } from "solid-js";
import { Match, Show, Switch } from "solid-js";
import { type EditorLanguage, languageForFile, lspLanguageForFile } from "~/adapters/languages";
import { BuildMenu } from "~/components/editor/BuildMenu";
import { SaveStateIndicator } from "~/components/editor/SaveStateIndicator";
import { STATUS_ITEM } from "~/components/editor/status-item";
import { inBackground } from "~/lib/in-background";
import { formatDuration } from "~/lib/time";
import { languageName } from "~/stores/dictionary-store";
import { activeFile, compileState, lastResult, project } from "~/stores/editor-store";
import { cursorCol, cursorLine } from "~/stores/editor-view-store";
import {
  grammarReports,
  grammarTotalCount,
  isUnchecked,
} from "~/stores/grammar-store";
import { restartServer, SERVER_NAMES, serverTrouble } from "~/stores/lsp-store";
import { integrationsSettings } from "~/stores/settings-store";
import { revealLogs } from "~/stores/ui-store";
import { touchAffordances } from "~/stores/viewport-store";

const LANGUAGE_NAMES: Record<EditorLanguage, string> = {
  latex: "LaTeX",
  typst: "Typst",
  markdown: "Markdown",
  plain: "Plain text",
};

export const StatusBar: Component = () => {
  const file = activeFile;
  const lnCol = () => {
    const l = cursorLine();
    const c = cursorCol();
    if (l == null || c == null) return null;
    return `Ln ${l}, Col ${c}`;
  };
  return (
    <div
      // One pixel more than its buttons need, for the line above them.
      class={`mono flex flex-shrink-0 items-center gap-3 whitespace-nowrap border-t border-glass-stroke px-3 text-xs text-fg-3 ${
        touchAffordances() ? "h-[45px]" : "h-[25px]"
      }`}
    >
      <Show when={file()}>
        {/* The first to be cut off where there is little room. */}
        <span class="flex min-w-0 items-center gap-3 overflow-hidden">
          <Show when={lnCol()} fallback={<span class="opacity-60">Ln –, Col –</span>}>
            <span>{lnCol()}</span>
          </Show>
          <span class="opacity-50">·</span>
          <span>{LANGUAGE_NAMES[languageForFile(file()!.relPath)]}</span>
        </span>
      </Show>
      <Show when={project()?.format === "latex"}>
        <BuildMenu />
      </Show>
      <span class="ml-auto flex h-full items-center gap-1.5">
        <SaveStateIndicator />
        <LanguageServerIndicator />
        <GrammarProblemsIndicator />
        <CompileIndicator />
      </span>
    </div>
  );
};

/** Shown only while the language server of the open file should run and does not. */
const LanguageServerIndicator: Component = () => {
  const server = () => {
    const f = activeFile();
    return f ? lspLanguageForFile(f.relPath) : null;
  };
  const trouble = () => {
    const s = server();
    return s ? serverTrouble(s) : undefined;
  };
  return (
    <Switch>
      <Match when={trouble() === "restarting"}>
        <span class="inline-flex items-center gap-1.5">
          <Loader2 size={12} class="animate-spin" />
          Restarting {SERVER_NAMES[server()!]}
        </span>
      </Match>
      <Match when={trouble() === "stopped"}>
        <button
          type="button"
          onClick={() => inBackground(restartServer(server()!))}
          title="Completion and checks from it are off. Select to start it again."
          class={STATUS_ITEM}
        >
          <span
            class="h-1.5 w-1.5 rounded-full"
            style={{ background: "var(--color-warn)" }}
          />
          {SERVER_NAMES[server()!]} stopped, restart
        </button>
      </Match>
    </Switch>
  );
};

const GrammarProblemsIndicator: Component = () => {
  // Why the active file is not checked comes before what is wrong elsewhere.
  const gap = () => {
    const report = grammarReports().get(activeFile()?.relPath ?? "");
    if (!report || !isUnchecked(report)) return null;
    return report.unclear
      ? "Language not clear"
      : `No ${languageName(report.languages[0])} dictionary`;
  };
  const problems = () => {
    const count = grammarTotalCount();
    return count > 0 ? `${count} problem${count === 1 ? "" : "s"}` : null;
  };
  const label = () => gap() ?? problems();
  return (
    <Show when={integrationsSettings().grammar.enabled && label()}>
      <button
        type="button"
        onClick={() => revealLogs("grammar")}
        title="Show spelling and grammar problems"
        class={STATUS_ITEM}
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          style={{ background: gap() ? "var(--color-info)" : "var(--color-warn)" }}
        />
        <SpellCheck size={12} />
        {label()}
      </button>
    </Show>
  );
};

/**
 * The last build of this session, and the way to its details. This is the one
 * place that says how it went while the logs are closed. A PDF from an earlier
 * session says nothing about a build, so nothing is here until there was one.
 */
const CompileIndicator: Component = () => {
  const count = (severity: "error" | "warning") =>
    lastResult()?.diagnostics.filter((d) => d.severity === severity).length ?? 0;
  const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const details = (): { tab: string; text: string; label: string } => {
    if (compileState() === "error") {
      // A compiler that could not even start reports no single problem.
      const errors = count("error") > 0 ? counted(count("error"), "error") : null;
      return {
        tab: "errors",
        text: errors ?? "Compile failed",
        label: errors ? `Compile failed, ${errors}` : "Compile failed",
      };
    }
    const time = formatDuration(lastResult()?.durationMs ?? 0);
    const took = lastResult()?.chapterOnly ? `Chapter only, ${time}` : time;
    const compiled = `${lastResult()?.chapterOnly ? "Only this chapter compiled" : "Compiled"} in ${time}`;
    const warnings = count("warning");
    return warnings > 0
      ? {
          tab: "warnings",
          text: `${took}, ${counted(warnings, "warning")}`,
          label: `${compiled} with ${counted(warnings, "warning")}`,
        }
      : { tab: "all", text: took, label: compiled };
  };
  return (
    <Switch>
      <Match when={compileState() === "compiling"}>
        <span class="inline-flex items-center gap-1.5 px-1.5">
          <Loader2 size={12} class="animate-spin" />
          Compiling…
        </span>
      </Match>
      <Match when={lastResult() && !lastResult()!.seeded && compileState() !== "idle"}>
        <button
          type="button"
          onClick={() => revealLogs(details().tab)}
          title="Show the build log"
          // The text alone would read "0.8 s, button": what it says about the
          // build is in the icon and its color.
          aria-label={`${details().label}. Show the build log`}
          class={`${STATUS_ITEM} ${
            compileState() === "ok" ? "text-[var(--color-ok)]" : "text-[var(--color-err)]"
          }`}
        >
          <Show when={compileState() === "ok"} fallback={<XCircle size={12} />}>
            <CheckCircle2 size={12} />
          </Show>
          {details().text}
        </button>
      </Match>
    </Switch>
  );
};
