import { CheckCircle2, Loader2, SpellCheck, XCircle } from "lucide-solid";
import type { Component } from "solid-js";
import { Match, Show, Switch } from "solid-js";
import { languageForFile, lspLanguageForFile } from "~/adapters/languages";
import { compileActiveProject } from "~/commands/actions";
import { BuildMenu } from "~/components/editor/BuildMenu";
import { SaveStateIndicator } from "~/components/editor/SaveStateIndicator";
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
import { revealCompileErrors, revealLogs } from "~/stores/ui-store";

export const StatusBar: Component = () => {
  const file = activeFile;
  const lnCol = () => {
    const l = cursorLine();
    const c = cursorCol();
    if (l == null || c == null) return null;
    return `Ln ${l}, Col ${c}`;
  };
  return (
    <div class="mono flex h-6 flex-shrink-0 items-center gap-3 border-t border-glass-stroke px-3 text-xs text-fg-3">
      <Show when={file()}>
        <Show when={lnCol()} fallback={<span class="opacity-60">Ln –, Col –</span>}>
          <span>{lnCol()}</span>
        </Show>
        <span class="opacity-50">·</span>
        <span class="capitalize">{languageForFile(file()!.relPath)}</span>
        <span class="opacity-50">·</span>
        <span>UTF-8</span>
      </Show>
      <Show when={project()?.format === "latex"}>
        <span class="opacity-50">·</span>
        <BuildMenu />
      </Show>
      <span class="ml-auto flex items-center gap-3">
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
          onClick={() => void restartServer(server()!)}
          title="Completion and checks from it are off. Select to start it again."
          class="lift inline-flex items-center gap-1.5 text-fg-3 hover:text-fg-2"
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
        class="lift inline-flex items-center gap-1.5 whitespace-nowrap text-fg-3 hover:text-fg-2"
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

const CompileIndicator: Component = () => {
  // Error → jump to the Errors console (same intent as the grammar indicator
  // above); otherwise re-run the compile — the orchestrator's compiling-guard
  // absorbs clicks while a build is already running.
  const onClick = () => {
    if (compileState() === "error") revealCompileErrors();
    else void compileActiveProject();
  };
  // A PDF left from an earlier session and a compile that never got to run
  // have no duration to show.
  const text = () => {
    const { seeded, durationMs } = lastResult()!;
    if (seeded) return "Last build";
    return durationMs === 0 && compileState() !== "ok" ? "" : `${durationMs}ms`;
  };
  return (
    <Show when={lastResult()}>
      <button
        type="button"
        onClick={onClick}
        title={
          compileState() === "error" ? "Show compile errors" : "Compile project"
        }
        // Content alone would name this "842ms, button" — state and action
        // live in icon + color, which screen readers can't see.
        aria-label={
          compileState() === "error"
            ? "Compile failed, show errors"
            : compileState() === "compiling"
              ? "Compiling"
              : lastResult()!.seeded
                ? "Showing the last build, compile project"
                : `Compiled in ${text()}, recompile`
        }
        class={`lift inline-flex items-center gap-1 ${
          compileState() === "ok"
            ? "text-[var(--color-ok)]"
            : compileState() === "error"
              ? "text-[var(--color-err)]"
              : "text-fg-3"
        }`}
      >
        <Show when={compileState() === "ok"}>
          <CheckCircle2 size={12} />
        </Show>
        <Show when={compileState() === "error"}>
          <XCircle size={12} />
        </Show>
        <Show when={compileState() === "compiling"}>
          <Loader2 size={12} class="animate-spin" />
        </Show>
        {text()}
      </button>
    </Show>
  );
};
