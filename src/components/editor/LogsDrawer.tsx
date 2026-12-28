/**
 * Bottom drawer ported from `design_files/old/Editor.html` (LogsDrawer, line
 * 7921+). Lives below the three-pane editor area and houses build output and
 * parsed diagnostics. Collapsible to a 36px header strip when minimized.
 *
 * Five tabs (all logs, errors, warnings, info, spelling and grammar), each icon
 * + name + counter only (no subheadings). The same tab set + bodies back both the
 * drawer and the in-preview `LogsView` variant.
 */

import {
  AlertTriangle,
  CheckCircle2,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Info,
  Save,
  SpellCheck,
  Terminal,
  X,
  XCircle,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on } from "solid-js";
import type { Diagnostic } from "~/adapters/types";
import { usesTectonic } from "~/adapters/latex/build-config";
import { Button } from "~/components/primitives/Button";
import { IconButton } from "~/components/primitives/IconButton";
import { type Msg, msg, t, tn, tr } from "~/i18n";
import {
  compileState,
  lastResult,
  liveLog,
  project,
  requestGotoProblem,
} from "~/stores/editor-store";
import { grammarTotalCount } from "~/stores/grammar-store";
import { logsTabIntent } from "~/stores/ui-store";
import { diagnosticHelp } from "~/lib/diagnostic-help";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { currentProblem } from "~/lib/problem-nav";
import { COMPILE_COMMAND_IDS, withShortcut } from "~/commands/registry";
import { copyLog, saveLog } from "~/lib/build-log";
import { handleTablistKeydown, rovingTabIndex } from "~/lib/tablist-nav";
import { formatDuration } from "~/lib/time";
import { touchAffordances } from "~/stores/viewport-store";
import { GrammarProblemsPanel } from "./GrammarProblemsPanel";

const TAB_IDS: readonly LogsTabId[] = ["all", "errors", "warnings", "info", "grammar"];
function asLogsTabId(raw: string): LogsTabId | null {
  return (TAB_IDS as readonly string[]).includes(raw) ? (raw as LogsTabId) : null;
}

type LogsTabId = "all" | "errors" | "warnings" | "info" | "grammar";
type DiagSeverity = "error" | "warning" | "info";

interface LogsTabDef {
  id: LogsTabId;
  label: Msg;
  icon: Component<{ size?: number; class?: string }>;
}

const TABS: LogsTabDef[] = [
  { id: "all", label: msg("All logs"), icon: Terminal },
  { id: "errors", label: msg("Errors"), icon: XCircle },
  { id: "warnings", label: msg("Warnings"), icon: AlertTriangle },
  { id: "info", label: msg("Info"), icon: Info },
  { id: "grammar", label: msg("Spelling"), icon: SpellCheck },
];

function diagCount(severity: DiagSeverity): number {
  return lastResult()?.diagnostics.filter((d) => d.severity === severity).length ?? 0;
}

/** Per-tab counter values. `all` has no badge. */
function tabCounts(): Record<LogsTabId, number> {
  return {
    all: 0,
    errors: diagCount("error"),
    warnings: diagCount("warning"),
    info: diagCount("info"),
    grammar: grammarTotalCount(),
  };
}

/** The tab to open on: what went wrong, or everything the compiler said. */
const firstTab = (): LogsTabId => (compileState() === "error" ? "errors" : "all");

/**
 * With `onClose` the drawer fills its parent and is closed as a whole, which is
 * how the sheet of the single-pane layout shows it. Without, it is the strip
 * below the editor that opens and folds away again.
 */
export const LogsDrawer: Component<{ onClose?: () => void }> = (props) => {
  const [tab, setTab] = createSignal<LogsTabId>(props.onClose ? firstTab() : "errors");
  const [minimized, setMinimized] = createSignal(!props.onClose);

  const counts = createMemo(tabCounts);

  const handleSelectTab = (id: LogsTabId) => {
    setTab(id);
    if (minimized()) setMinimized(false);
  };

  // Auto-expand on compile failure so diagnostics surface without a click.
  createEffect(
    on(compileState, (state) => {
      if (state === "error") {
        setMinimized(false);
        setTab("errors");
      }
    }),
  );

  // Status-bar "N problems" (and any future caller) can raise a specific tab.
  createEffect(
    on(
      logsTabIntent,
      (intent) => {
        if (!intent) return;
        const id = asLogsTabId(intent.tab);
        if (!id) return;
        setTab(id);
        setMinimized(false);
      },
      { defer: true },
    ),
  );

  return (
    <div
      data-pane="logs"
      class="glass flex flex-col overflow-hidden rounded-xl"
      style={
        props.onClose
          ? { height: "100%" }
          // Minimized height = the header strip's height, which grows to fit
          // the 44px tabs on coarse pointers (h-12 below).
          : { height: minimized() ? (touchAffordances() ? "48px" : "36px") : "240px" }
      }
    >
      {/* Header */}
      <div
        class="flex flex-shrink-0 items-center gap-0.5 border-b border-glass-stroke px-2"
        classList={{
          "h-12": touchAffordances(),
          "h-9": !touchAffordances(),
        }}
      >
        <div
          role="tablist"
          aria-label={t("Log panels")}
          onKeyDown={(e) =>
            handleTablistKeydown(e, {
              count: TABS.length,
              activeIndex: TABS.findIndex((t) => t.id === tab()),
              activate: (i) => handleSelectTab(TABS[i].id),
            })
          }
          class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scroll"
        >
          <For each={TABS}>
            {(t) => {
              const active = () => tab() === t.id && !minimized();
              const count = () => counts()[t.id];
              return (
                <button
                  type="button"
                  role="tab"
                  id={`logs-tab-${t.id}`}
                  aria-controls="logs-tabpanel"
                  aria-selected={active()}
                  // Roving tabindex keys off the selected tab, not `active()`:
                  // while minimized no tab is "active", and an all -1 strip
                  // would drop out of the Tab order entirely.
                  tabIndex={rovingTabIndex(tab() === t.id)}
                  onClick={() => handleSelectTab(t.id)}
                  class={`relative flex flex-shrink-0 items-center gap-1.5 px-2.5 text-sm font-medium ${
                    active() ? "text-fg-1" : "text-fg-3 hover:text-fg-2"
                  }`}
                  classList={{
                    "h-11": touchAffordances(),
                    "h-8": !touchAffordances(),
                  }}
                >
                  <t.icon size={12} class="" />
                  {tr(t.label)}
                  <Show when={count() > 0}>
                    <span
                      class="mono rounded-full px-1.5 py-0.5 text-[10px]"
                      style={{
                        background: active()
                          ? "color-mix(in srgb, var(--color-accent-1) 18%, transparent)"
                          : "var(--color-control-fill)",
                        color: active() ? "var(--color-fg-1)" : "var(--color-fg-3)",
                      }}
                    >
                      {count()}
                    </span>
                  </Show>
                  <Show when={active()}>
                    <span
                      class="absolute -bottom-px left-2.5 right-2.5 h-[2px] rounded"
                      style={{
                        background:
                          "linear-gradient(90deg, var(--color-accent-1), var(--color-accent-2))",
                      }}
                    />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>

        <Show
          when={props.onClose}
          fallback={
            <IconButton
              label={minimized() ? t("Expand logs") : t("Minimize logs")}
              size="md"
              touchTarget
              onClick={() => setMinimized((v) => !v)}
            >
              <Show when={minimized()} fallback={<ChevronsDown size={12} />}>
                <ChevronsUp size={12} />
              </Show>
            </IconButton>
          }
        >
          {(close) => (
            <IconButton label={t("Close logs")} size="md" touchTarget onClick={() => close()()}>
              <X size={16} />
            </IconButton>
          )}
        </Show>
      </div>

      {/* Body — single shared tabpanel whose content swaps with the tab
          (mirrors the EditorSidebar wiring). */}
      <Show when={!minimized()}>
        <div
          id="logs-tabpanel"
          role="tabpanel"
          aria-labelledby={`logs-tab-${tab()}`}
          class="min-h-0 flex-1 overflow-auto scroll"
        >
          <TabBody tab={tab()} />
        </div>
      </Show>
    </div>
  );
};

// Shared body switch for both the drawer and the in-preview LogsView.
const TabBody: Component<{ tab: LogsTabId }> = (props) => (
  <Switch>
    <Match when={props.tab === "all"}>
      <LogsTabBody />
    </Match>
    <Match when={props.tab === "errors"}>
      <DiagnosticsTab severity="error" primary />
    </Match>
    <Match when={props.tab === "warnings"}>
      <DiagnosticsTab severity="warning" />
    </Match>
    <Match when={props.tab === "info"}>
      <DiagnosticsTab severity="info" />
    </Match>
    <Match when={props.tab === "grammar"}>
      <GrammarProblemsPanel />
    </Match>
  </Switch>
);

// =================================================================
// All logs tab — raw build output
// =================================================================

/** Line ceiling for the rendered log view — the full text still lives in
 *  `lastResult().log`; a verbose build must degrade to a tail, not a frozen
 *  pane (one giant text node re-laid-out per update). */
const MAX_LOG_LINES = 5000;

const LogsTabBody: Component = () => {
  // While a build runs, show the live stream (Rust LogSink chunks); after it
  // lands, the result's full (cap-annotated) log takes over.
  const text = createMemo(() =>
    compileState() === "compiling" ? liveLog() : (lastResult()?.log ?? ""),
  );
  const view = createMemo(() => {
    const all = text().split("\n");
    return all.length > MAX_LOG_LINES
      ? { lines: all.slice(all.length - MAX_LOG_LINES), dropped: all.length - MAX_LOG_LINES }
      : { lines: all, dropped: 0 };
  });
  let bottom: HTMLDivElement | undefined;
  // Follow the stream: per-line <For> reconciliation keeps the shared prefix
  // mounted, so this only scrolls, never re-renders the whole pane.
  createEffect(() => {
    liveLog();
    if (compileState() === "compiling") bottom?.scrollIntoView({ block: "end" });
  });
  return (
    <Show
      when={text().trim().length > 0}
      fallback={
        <EmptyTab
          title={compileState() === "compiling" ? t("Compiling…") : t("No build log yet")}
          body={
            compileState() === "compiling"
              ? t("Waiting for compiler output.")
              : t("Hit {command} to see compiler output here.", {
                  command: withShortcut(t("Compile"), ...COMPILE_COMMAND_IDS),
                })
          }
        />
      }
    >
      <Show when={compileState() !== "compiling"}>
        <div class="flex items-center gap-1 px-2 pt-2">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Copy size={12} />}
            onClick={() => inBackground(copyLog())}
          >
            {t("Copy full log")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Save size={12} />}
            onClick={() => inBackground(saveLog())}
          >
            {t("Save log…")}
          </Button>
        </div>
      </Show>
      <div class="mono-output select-text p-3 text-xs leading-[1.55] text-fg-2">
        <Show when={view().dropped > 0}>
          <div class="pb-2 italic opacity-70">
            {tn(
              view().dropped,
              "{n} earlier line hidden. Copy or save the log to see all of it.",
              "{n} earlier lines hidden. Copy or save the log to see all of it.",
            )}
          </div>
        </Show>
        <For each={view().lines}>
          {(l) => <div class="whitespace-pre-wrap break-words">{l || " "}</div>}
        </For>
        <div ref={bottom} />
      </div>
    </Show>
  );
};

// =================================================================
// Errors / Warnings / Info — one flat IssueCard list per severity.
// The `primary` (Errors) tab also carries the success + raw-log-tail cards.
// =================================================================

const SEVERITY_ICON: Record<DiagSeverity, Component<{ size?: number }>> = {
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
};

const DiagnosticsTab: Component<{ severity: DiagSeverity; primary?: boolean }> = (props) => {
  const result = lastResult;
  const all = createMemo(
    () => result()?.diagnostics.filter((d) => d.severity === props.severity) ?? [],
  );
  // Distro/package diagnostics (hyperref.sty and friends) have no jump target
  // and rarely concern the user's own document — collapsed behind a count.
  const items = createMemo(() => all().filter((d) => d.scope !== "external"));
  const external = createMemo(() => all().filter((d) => d.scope === "external"));
  const [showExternal, setShowExternal] = createSignal(false);
  const errs = createMemo(
    () => result()?.diagnostics.filter((d) => d.severity === "error") ?? [],
  );
  const Icon = SEVERITY_ICON[props.severity];
  const tectonic = createMemo(() => usesTectonic(project()));

  return (
    <Show
      when={result()}
      fallback={
        <EmptyTab
          title={t("Nothing yet")}
          body={t("Compile a document to surface diagnostics here.")}
        />
      }
    >
      <div class="space-y-2 p-3">
        <For each={items()}>
          {(d) => (
            <IssueCard
              severity={props.severity}
              icon={<Icon size={12} />}
              title={describeIpcError(d.message)}
              meta={`${d.file}:${d.line}`}
              context={d.context}
              help={diagnosticHelp(d, tectonic())}
              current={currentProblem() === d}
              onJump={
                d.file && d.scope !== "external"
                  ? () => requestGotoProblem(d)
                  : undefined
              }
            />
          )}
        </For>
        <Show when={external().length > 0}>
          <button
            type="button"
            class="w-full rounded-lg px-3 py-2 text-left text-xs text-fg-2 transition-colors hover:text-fg-1"
            style={{
              background: "var(--color-control-fill)",
              border: "1px solid var(--color-control-stroke)",
            }}
            onClick={() => setShowExternal((v) => !v)}
          >
            {showExternal()
              ? tn(
                  external().length,
                  "Hide {n} from packages and classes",
                  "Hide {n} from packages and classes",
                )
              : tn(
                  external().length,
                  "Show {n} from packages and classes",
                  "Show {n} from packages and classes",
                )}
          </button>
          <Show when={showExternal()}>
            <For each={external()}>
              {(d) => (
                <IssueCard
                  severity={props.severity}
                  icon={<Icon size={12} />}
                  title={describeIpcError(d.message)}
                  meta={t("{place} (external)", { place: `${d.file}:${d.line}` })}
                  context={d.context}
                  help={diagnosticHelp(d, tectonic())}
                />
              )}
            </For>
          </Show>
        </Show>
        {/* Non-primary tabs: a quiet empty state when this severity is clear. */}
        <Show when={!props.primary && items().length === 0 && external().length === 0}>
          <EmptyTab title={t("Nothing here")} body={t("No diagnostics of this kind.")} />
        </Show>
        {/* Errors tab only: success + failure summary cards. A seeded result
            never compiled, so claiming "Compiled successfully" would lie. */}
        <Show
          when={
            props.primary &&
            result()!.ok &&
            !result()!.seeded &&
            errs().length === 0
          }
        >
          <IssueCard
            severity="success"
            icon={<CheckCircle2 size={12} />}
            title={t("Compiled successfully")}
            meta={formatDuration(result()!.durationMs)}
          />
        </Show>
        <Show when={props.primary && result()!.seeded === true}>
          <EmptyTab
            title={t("Showing the last build")}
            body={t("The preview was restored from disk. Compile to refresh it and surface diagnostics.")}
          />
        </Show>
        <Show when={props.primary && !result()!.ok && errs().length === 0}>
          <div
            class="rounded-lg p-3"
            style={{
              background: "var(--color-control-fill)",
              border: "1px solid var(--color-control-stroke)",
              "border-left": "2px solid var(--color-err)",
            }}
          >
            <div class="flex items-start gap-2.5">
              <div
                class="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md"
                style={{ background: "color-mix(in srgb, var(--color-err) 12%, transparent)" }}
              >
                <XCircle size={12} style={{ color: "var(--color-err)" }} />
              </div>
              <div class="flex-1">
                <div class="text-sm font-semibold" style={{ color: "var(--color-err)" }}>
                  {t("Compile failed. The All logs tab has the full output.")}
                </div>
                <pre class="mono-output select-text mt-2 max-h-[120px] overflow-auto whitespace-pre-wrap text-xs text-fg-3 scroll">
                  {result()!.log.slice(-500)}
                </pre>
              </div>
            </div>
          </div>
        </Show>
      </div>
    </Show>
  );
};

const SEVERITY_FG: Record<"error" | "warning" | "info" | "success", string> = {
  error: "var(--color-err)",
  warning: "var(--color-warn)",
  info: "var(--color-fg-3)",
  success: "var(--color-ok)",
};

/** `onJump` makes the card clickable — jumps the editor to file:line. */
const IssueCard: Component<{
  severity: "error" | "warning" | "info" | "success";
  icon: JSX.Element;
  title: string;
  meta: string;
  context?: Diagnostic["context"];
  help?: string | null;
  /** The problem the next/previous commands went to last. */
  current?: boolean;
  onJump?: () => void;
}> = (props) => (
  <button
    type="button"
    disabled={!props.onJump}
    onClick={() => props.onJump?.()}
    title={props.onJump ? t("Jump to source") : undefined}
    aria-current={props.current ? "true" : undefined}
    data-current-problem={props.current ? "" : undefined}
    class="block w-full rounded-lg p-3 text-left enabled:hover:bg-[var(--color-control-fill-hover)]"
    style={{
      background: "var(--color-control-fill)",
      border: `1px solid var(${props.current ? "--color-accent-1" : "--color-control-stroke"})`,
      "border-left": `2px solid ${SEVERITY_FG[props.severity]}`,
    }}
  >
    <div class="flex items-start gap-2.5">
      <div
        class="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md"
        style={{
          background: `color-mix(in srgb, ${SEVERITY_FG[props.severity]} 12%, transparent)`,
          color: SEVERITY_FG[props.severity],
        }}
      >
        {props.icon}
      </div>
      <div class="flex-1 min-w-0">
        <div class="flex flex-wrap items-baseline gap-x-2">
          <span
            class="min-w-0 select-text break-words text-sm font-semibold"
            style={{ color: SEVERITY_FG[props.severity] }}
          >
            {props.title}
          </span>
          <span class="mono min-w-0 select-text break-all text-xs text-fg-3">{props.meta}</span>
        </div>
        <Show when={props.context}>
          <div class="mono-output select-text mt-1 break-words text-xs text-fg-2">
            {props.context}
          </div>
        </Show>
        <Show when={props.help}>
          <div class="select-text mt-1 text-xs leading-relaxed text-fg-2">{props.help}</div>
        </Show>
      </div>
    </div>
  </button>
);

const EmptyTab: Component<{ title: string; body: string }> = (props) => (
  <div class="flex h-full flex-col items-center justify-center gap-2 px-6 py-8 text-center">
    <div class="text-base font-semibold text-fg-1">{props.title}</div>
    <div class="max-w-[380px] text-xs leading-relaxed text-fg-3">{props.body}</div>
  </div>
);

// =================================================================
// LogsView — full-pane variant rendered inside the preview pane when
// `consolePosition === "pdf-tab"` and `previewMode === "console"`. Same five
// tabs as the drawer, rendered as a compact selector row (icon + name + count).
// =================================================================

export const LogsView: Component = () => {
  const [tab, setTab] = createSignal<LogsTabId>(firstTab());
  const counts = createMemo(tabCounts);

  // The preview switch into console mode is owned by the caller (status bar);
  // this only picks the requested tab once the view is mounted.
  createEffect(
    on(
      logsTabIntent,
      (intent) => {
        if (!intent) return;
        const id = asLogsTabId(intent.tab);
        if (id) setTab(id);
      },
      { defer: true },
    ),
  );

  return (
    <div class="flex h-full flex-col gap-2 p-2" style={{ background: "var(--color-overlay-dim)" }}>
      <div
        class="grid flex-shrink-0 gap-1.5"
        style={{
          "grid-template-columns": `repeat(${TABS.length}, minmax(0, 1fr))`,
        }}
      >
        <For each={TABS}>
          {(t) => (
            <CompactSelector
              active={tab() === t.id}
              onClick={() => setTab(t.id)}
              icon={<t.icon size={13} />}
              label={tr(t.label)}
              count={counts()[t.id] || undefined}
            />
          )}
        </For>
      </div>

      <div
        class="glass-soft flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl"
        style={{ border: "1px solid var(--color-glass-stroke)" }}
      >
        <div class="min-h-0 flex-1 overflow-auto scroll">
          <TabBody tab={tab()} />
        </div>
      </div>
    </div>
  );
};

const CompactSelector: Component<{
  active: boolean;
  onClick: () => void;
  icon: JSX.Element;
  label: string;
  count?: number;
}> = (props) => (
  <button
    type="button"
    onClick={props.onClick}
    aria-pressed={props.active}
    class="lift glass-soft flex min-w-0 flex-col items-center gap-1 rounded-lg px-1.5 py-2 text-center"
    style={
      props.active
        ? {
            background: "color-mix(in srgb, var(--color-accent-1) 10%, transparent)",
            border: "1px solid color-mix(in srgb, var(--color-accent-1) 45%, transparent)",
            color: "var(--color-fg-1)",
          }
        : { border: "1px solid var(--color-glass-stroke)", color: "var(--color-fg-2)" }
    }
  >
    <span class="flex items-center gap-1">
      {props.icon}
      <Show when={props.count !== undefined && props.count > 0}>
        <span class="mono rounded-full px-1 text-[10px]" style={{ background: "var(--color-control-fill)" }}>
          {props.count}
        </span>
      </Show>
    </span>
    <span class="block w-full truncate text-[11px] font-medium">{props.label}</span>
  </button>
);
