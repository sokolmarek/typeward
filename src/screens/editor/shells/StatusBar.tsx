import { CheckCircle2, Loader2, XCircle } from "lucide-solid";
import type { Component } from "solid-js";
import { Match, Show, Switch } from "solid-js";
import { type EditorLanguage, languageForFile, lspLanguageForFile } from "~/adapters/languages";
import { BuildMenu } from "~/components/editor/BuildMenu";
import { SaveStateIndicator } from "~/components/editor/SaveStateIndicator";
import { SpellingItem } from "~/components/editor/SpellingItem";
import { STATUS_ITEM } from "~/components/editor/status-item";
import { t, tn } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { formatDuration } from "~/lib/time";
import { activeFile, compileState, lastResult, project } from "~/stores/editor-store";
import { cursorCol, cursorLine } from "~/stores/editor-view-store";
import { restartServer, SERVER_NAMES, serverTrouble } from "~/stores/lsp-store";
import { revealLogs } from "~/stores/ui-store";
import { touchAffordances } from "~/stores/viewport-store";

const LANGUAGE_NAMES: Record<Exclude<EditorLanguage, "plain">, string> = {
  latex: "LaTeX",
  typst: "Typst",
  markdown: "Markdown",
};

export const StatusBar: Component = () => {
  const file = activeFile;
  const lnCol = () => {
    const line = cursorLine();
    const column = cursorCol();
    if (line == null || column == null) return null;
    return t("Ln {line}, Col {column}", { line, column });
  };
  const languageName = (relPath: string) => {
    const language = languageForFile(relPath);
    return language === "plain" ? t("Plain text") : LANGUAGE_NAMES[language];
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
          <Show
            when={lnCol()}
            fallback={
              <span class="opacity-60">
                {t("Ln {line}, Col {column}", { line: "–", column: "–" })}
              </span>
            }
          >
            <span>{lnCol()}</span>
          </Show>
          <span class="opacity-50">·</span>
          <span>{languageName(file()!.relPath)}</span>
        </span>
      </Show>
      <Show when={project()?.format === "latex"}>
        <BuildMenu />
      </Show>
      <span class="ml-auto flex h-full items-center gap-1.5">
        <SaveStateIndicator />
        <LanguageServerIndicator />
        <SpellingItem />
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
          {t("Restarting {server}", { server: SERVER_NAMES[server()!] })}
        </span>
      </Match>
      <Match when={trouble() === "stopped"}>
        <button
          type="button"
          onClick={() => inBackground(restartServer(server()!))}
          title={t("Completion and checks from it are off. Select to start it again.")}
          class={STATUS_ITEM}
        >
          <span
            class="h-1.5 w-1.5 rounded-full"
            style={{ background: "var(--color-warn)" }}
          />
          {t("{server} stopped, restart", { server: SERVER_NAMES[server()!] })}
        </button>
      </Match>
    </Switch>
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
  const details = (): { tab: string; text: string; label: string } => {
    if (compileState() === "error") {
      // A compiler that could not even start reports no single problem.
      const errors = count("error");
      return {
        tab: "errors",
        text: errors > 0 ? tn(errors, "{n} error", "{n} errors") : t("Compile failed"),
        label:
          errors > 0
            ? tn(errors, "Compile failed, {n} error", "Compile failed, {n} errors")
            : t("Compile failed"),
      };
    }
    const time = formatDuration(lastResult()?.durationMs ?? 0);
    const [took, compiled] = lastResult()?.chapterOnly
      ? [t("Chapter only, {time}", { time }), t("Only this chapter compiled in {time}", { time })]
      : [time, t("Compiled in {time}", { time })];
    if (count("warning") === 0) return { tab: "all", text: took, label: compiled };
    const warnings = tn(count("warning"), "{n} warning", "{n} warnings");
    return {
      tab: "warnings",
      text: `${took}, ${warnings}`,
      label: t("{compiled} with {warnings}", { compiled, warnings }),
    };
  };
  return (
    <Switch>
      <Match when={compileState() === "compiling"}>
        <span class="inline-flex items-center gap-1.5 px-1.5">
          <Loader2 size={12} class="animate-spin" />
          {t("Compiling…")}
        </span>
      </Match>
      <Match when={lastResult() && !lastResult()!.seeded && compileState() !== "idle"}>
        <button
          type="button"
          onClick={() => revealLogs(details().tab)}
          title={t("Show the build log")}
          // The text alone would read "0.8 s, button": what it says about the
          // build is in the icon and its color.
          aria-label={t("{result}. Show the build log", { result: details().label })}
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
