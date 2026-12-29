/**
 * Problems panel for spelling and grammar (per
 * `design_files/design_samples/harper.png`). Shared by both Logs surfaces, the
 * bottom `LogsDrawer` and the in-preview `LogsView`, via its own tab.
 *
 * Notice: what keeps the active file from being checked, with the way out.
 * Header: total count + per-family dot+count chips that toggle a family filter,
 * and the languages the active file is checked in.
 * Body: one expandable card per issue (family dot + humanized kind + truncated
 * message; chevron reveals the full message, suggestion chips, Ignore, and —
 * for spelling — Add to dictionary). Clicking a card jumps the editor to the
 * issue via `requestGotoSource`.
 *
 * Kind → family colours come from the single source `src/lib/grammar/kinds.ts`.
 * A suggestion changes the text, so it is enabled only for the file in the
 * editor. Ignoring an issue and adding a word work for every file.
 */

import type { EditorView } from "@codemirror/view";
import { ChevronDown } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show, createMemo, createResource, createSignal } from "solid-js";

import { MissingDictionary } from "~/components/editor/MissingDictionary";
import { openProjectSettings } from "~/components/editor/ProjectSettingsDialog";
import { Button } from "~/components/primitives/Button";
import { t, tn } from "~/i18n";
import { compare } from "~/i18n/format";
import type * as ipc from "~/ipc";
import { lineColToPos } from "~/lib/grammar/cm6";
import {
  addToDictionary,
  applyReplacement,
  ignoreIssue,
  liveIssues,
  messageOf,
  recheckGrammar,
  replacementLabel,
  suggestionsFor,
  type LiveIssue,
} from "~/lib/grammar/issues";
import {
  GRAMMAR_FAMILIES,
  GRAMMAR_FAMILY_META,
  familyForKind,
  humanizeKind,
  type GrammarFamily,
} from "~/lib/grammar/kinds";
import { inBackground } from "~/lib/in-background";
import { activeFile, requestGotoSource } from "~/stores/editor-store";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { languageNames } from "~/stores/dictionary-store";
import {
  grammarReports,
  isUnchecked,
  type GrammarFileReport,
} from "~/stores/grammar-store";
import { integrationsSettings } from "~/stores/settings-store";

interface GrammarIssue {
  id: string;
  file: string;
  family: GrammarFamily;
  diag: ipc.GrammarDiagnostic;
}

function collectIssues(): GrammarIssue[] {
  const out: GrammarIssue[] = [];
  for (const entry of grammarReports().values()) {
    entry.items.forEach((diag, i) => {
      out.push({
        id: `${entry.file}:${diag.line}:${diag.col}:${diag.contextHash}:${i}`,
        file: entry.file,
        family: familyForKind(diag.kind),
        diag,
      });
    });
  }
  out.sort(
    (a, b) => compare(a.file, b.file) || a.diag.line - b.diag.line,
  );
  return out;
}

/**
 * Where an issue of the panel is in the editor now. The text may have moved
 * since it was checked, and may no longer have the issue at all. Of several
 * alike, the one nearest to the place the panel knows.
 */
function findLiveIssue(
  view: EditorView,
  issue: ipc.GrammarDiagnostic,
): LiveIssue | undefined {
  const estimate = lineColToPos(view, issue.line, issue.col);
  return liveIssues(view)
    .filter((live) => live.issue.contextHash === issue.contextHash)
    .sort((a, b) => Math.abs(a.from - estimate) - Math.abs(b.from - estimate))[0];
}

export const GrammarProblemsPanel: Component = () => {
  const grammarEnabled = () => integrationsSettings().grammar.enabled;
  const issues = createMemo(collectIssues);
  const activeReport = createMemo(() =>
    grammarReports().get(activeFile()?.relPath ?? ""),
  );

  const notChecked = () => {
    const report = activeReport();
    return !!report && isUnchecked(report);
  };
  const checkedLanguages = () => {
    const report = activeReport();
    return report?.languages.filter((tag) => !report.missing.includes(tag)) ?? [];
  };

  const [activeFilters, setActiveFilters] = createSignal<Set<GrammarFamily>>(
    new Set(),
  );
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set());

  const counts = createMemo(() => {
    const c: Record<GrammarFamily, number> = {
      spelling: 0,
      grammar: 0,
      style: 0,
      misc: 0,
    };
    for (const issue of issues()) c[issue.family] += 1;
    return c;
  });

  const visible = createMemo(() => {
    const filters = activeFilters();
    if (filters.size === 0) return issues();
    return issues().filter((issue) => filters.has(issue.family));
  });

  const toggleFilter = (family: GrammarFamily) => {
    setActiveFilters((prev) => {
      const next = new Set(prev);
      if (next.has(family)) next.delete(family);
      else next.add(family);
      return next;
    });
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div class="flex h-full flex-col">
      <Show when={activeReport()}>{(report) => <LanguageNotice report={report()} />}</Show>
      <Show
        when={issues().length > 0}
        fallback={
          // The notice has said it all.
          <Show when={!notChecked()}>
            <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center">
              <div class="text-base font-semibold text-fg-1">
                {grammarEnabled() ? t("No problems found") : t("Spelling and grammar are not checked")}
              </div>
              <div class="max-w-[380px] text-xs leading-relaxed text-fg-3">
                {grammarEnabled()
                  ? t("Files are checked once you open them.")
                  : t("Turn the check on in Settings, under Spelling and grammar.")}
              </div>
            </div>
          </Show>
        }
      >
        {/* Header — total + per-family filter chips */}
        <div class="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-b border-glass-stroke px-3 py-2">
          <span class="mr-1 text-sm font-semibold text-fg-1">
            {tn(issues().length, "{n} problem", "{n} problems")}
          </span>
          <For each={GRAMMAR_FAMILIES}>
            {(family) => {
              const meta = GRAMMAR_FAMILY_META[family];
              const active = () => activeFilters().has(family);
              return (
                <Show when={counts()[family] > 0}>
                  <button
                    type="button"
                    aria-pressed={active()}
                    onClick={() => toggleFilter(family)}
                    class="lift flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium"
                    style={
                      active()
                        ? {
                            background: `color-mix(in srgb, ${meta.cssVar} 16%, transparent)`,
                            border: `1px solid color-mix(in srgb, ${meta.cssVar} 55%, transparent)`,
                            color: "var(--color-fg-1)",
                          }
                        : {
                            border: "1px solid var(--color-glass-stroke)",
                            color: "var(--color-fg-2)",
                          }
                    }
                  >
                    <span
                      class="h-1.5 w-1.5 rounded-full"
                      style={{ background: meta.cssVar }}
                    />
                    {meta.label}
                    <span class="mono text-fg-3">{counts()[family]}</span>
                  </button>
                </Show>
              );
            }}
          </For>
          <Show when={checkedLanguages().length > 0}>
            <button
              type="button"
              onClick={openProjectSettings}
              title={t("Choose the languages of this project")}
              class="lift ml-auto rounded-md px-2 py-0.5 text-xs text-fg-3 hover:bg-[var(--color-control-fill-hover)] hover:text-fg-1"
            >
              {t("Checked in {languages}", { languages: languageNames(checkedLanguages()) })}
            </button>
          </Show>
        </div>

        {/* Body — one card per issue */}
        <div class="min-h-0 flex-1 space-y-2 overflow-auto p-3 scroll">
          <For each={visible()}>
            {(issue) => (
              <IssueRow
                issue={issue}
                open={expanded().has(issue.id)}
                onToggle={() => toggleExpanded(issue.id)}
              />
            )}
          </For>
        </div>
      </Show>
    </div>
  );
};

/** What keeps a file from being checked, or nothing. */
const LanguageNotice: Component<{ report: GrammarFileReport }> = (props) => (
  <Show when={props.report.unclear || props.report.missing.length > 0}>
    <div
      role="status"
      class="flex flex-shrink-0 flex-col gap-2 border-b border-glass-stroke px-3 py-2.5"
      style={{ background: "color-mix(in srgb, var(--color-info) 10%, transparent)" }}
    >
      <For each={props.report.missing}>
        {(language) => <MissingDictionary language={language} />}
      </For>
      <Show when={props.report.unclear}>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-fg-2">
          <span>
            {t("Most of {file} does not look like {languages}, so it was not checked.", {
              file: props.report.file,
              languages: languageNames(props.report.languages),
            })}
          </span>
          <Button size="sm" onClick={openProjectSettings}>
            {t("Choose the language")}
          </Button>
        </div>
      </Show>
    </div>
  </Show>
);

const IssueRow: Component<{
  issue: GrammarIssue;
  open: boolean;
  onToggle: () => void;
}> = (props) => {
  const meta = () => GRAMMAR_FAMILY_META[props.issue.family];
  const diag = () => props.issue.diag;
  const isActiveFile = () => activeFile()?.relPath === props.issue.file;
  const [suggestions] = createResource(() => props.open && diag(), suggestionsFor);

  const jump = () =>
    requestGotoSource(props.issue.file, diag().line);

  const applySuggestion = (replacement: string) => {
    const view = getActiveEditorView();
    if (!view || !isActiveFile()) return;
    const live = findLiveIssue(view, diag());
    if (live) applyReplacement(view, live.from, live.to, replacement);
    else recheckGrammar();
  };

  return (
    <div
      class="rounded-lg"
      style={{
        background: "var(--color-control-fill)",
        border: "1px solid var(--color-control-stroke)",
      }}
    >
      {/* Header row — click jumps to source; chevron toggles detail. */}
      <div class="flex items-center gap-2 px-3 py-2">
        {/* The place moves to a line of its own in a narrow pane. */}
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <button
            type="button"
            onClick={jump}
            title={t("Jump to source")}
            class="flex min-w-[min(100%,11rem)] flex-1 items-center gap-2 text-left"
          >
            <span
              class="h-2 w-2 flex-shrink-0 rounded-full"
              style={{ background: meta().cssVar }}
            />
            <span class="flex-shrink-0 text-sm font-semibold text-fg-1">
              {humanizeKind(diag().kind)}
            </span>
            <span class="truncate text-sm text-fg-2">{messageOf(diag())}</span>
          </button>
          <span class="mono max-w-full truncate text-xs text-fg-3">
            {props.issue.file}:{diag().line}
          </span>
        </div>
        <button
          type="button"
          onClick={props.onToggle}
          aria-expanded={props.open}
          aria-label={props.open ? t("Collapse") : t("Expand")}
          class="lift flex h-6 w-6 flex-shrink-0 items-center justify-center rounded hover:bg-[var(--color-control-fill-hover)]"
        >
          <ChevronDown
            size={14}
            class="opacity-60 transition-transform"
            style={props.open ? { transform: "rotate(180deg)" } : undefined}
          />
        </button>
      </div>

      <Show when={props.open}>
        <div class="space-y-2 border-t border-glass-stroke px-3 py-2">
          <div class="text-sm text-fg-2">{messageOf(diag())}</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <Show when={diag().word && suggestions.loading}>
              <span class="text-xs text-fg-3">{t("Looking for suggestions…")}</span>
            </Show>
            <Show when={diag().word && suggestions()?.length === 0}>
              <span class="text-xs text-fg-3">{t("No suggestions")}</span>
            </Show>
            <For each={suggestions()}>
              {(s) => (
                <button
                  type="button"
                  disabled={!isActiveFile()}
                  onClick={() => applySuggestion(s)}
                  title={
                    isActiveFile()
                      ? t("Apply suggestion")
                      : t("Open this file to apply")
                  }
                  class="lift rounded-md px-2 py-0.5 text-xs font-medium enabled:hover:bg-[var(--color-control-fill-hover)] disabled:opacity-[var(--ui-disabled-opacity)]"
                  style={{
                    background: "var(--color-control-fill)",
                    border: "1px solid var(--color-control-stroke)",
                    color: "var(--color-fg-1)",
                  }}
                >
                  {replacementLabel(s)}
                </button>
              )}
            </For>
            <Show when={diag().word}>
              {(word) => (
                <button
                  type="button"
                  onClick={() => inBackground(addToDictionary(word()))}
                  class="lift rounded-md px-2 py-0.5 text-xs font-medium hover:bg-[var(--color-control-fill-hover)]"
                  style={{
                    border: "1px solid var(--color-control-stroke)",
                    color: "var(--color-fg-2)",
                  }}
                >
                  {t("Add to dictionary")}
                </button>
              )}
            </Show>
            <button
              type="button"
              onClick={() => inBackground(ignoreIssue(diag()))}
              title={t("Ignore this issue everywhere")}
              class="lift rounded-md px-2 py-0.5 text-xs font-medium hover:bg-[var(--color-control-fill-hover)]"
              style={{
                border: "1px solid var(--color-control-stroke)",
                color: "var(--color-fg-2)",
              }}
            >
              {t("Ignore")}
            </button>
            <button
              type="button"
              onClick={jump}
              class="lift ml-auto rounded-md px-2 py-0.5 text-xs font-medium hover:bg-[var(--color-control-fill-hover)]"
              style={{
                border: "1px solid var(--color-control-stroke)",
                color: "var(--color-fg-2)",
              }}
            >
              {t("Open file")}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
};
