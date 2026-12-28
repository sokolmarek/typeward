/**
 * CodeMirror 6 linter extension for spelling and grammar (Rust, in-process).
 *
 * Built on `@codemirror/lint`, the same primitive the LSP diagnostics use. We
 * debounce 400ms after typing pauses so the IPC isn't hammered mid-thought.
 * Each issue becomes a CM6 `Diagnostic` carrying:
 *  - a per-kind `markClass` (`cm-lint-<kind>`) so spelling / grammar / style
 *    underlines can be styled differently (see the theme CSS);
 *  - a kind chip prepended to the tooltip message;
 *  - up to three one-click replacements, plus "Add to dictionary" (spelling
 *    only) and "Ignore".
 *
 * Every pass also mirrors its report into `grammar-store`, for the Spelling and
 * grammar tab of the Logs panel and the status bar.
 */

import { forEachDiagnostic, linter, type Action, type Diagnostic } from "@codemirror/lint";
import type { Extension, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { recordError } from "~/lib/telemetry";
import {
  grammarReports,
  removeGrammarFileReport,
  setGrammarFileReport,
} from "~/stores/grammar-store";
import {
  addToDictionary,
  applyReplacement,
  asksForRecheck,
  ignoreIssue,
  languagesChanged,
  liveIssues,
  messageOf,
  recheckView,
  replacementLabel,
  suggestionsFor,
  trackCheckedView,
  type GrammarCmDiagnostic,
} from "./issues";
import { familyForKind, familyMetaForKind, humanizeKind } from "./kinds";

const DEBOUNCE_MS = 400;

export interface GrammarLinterOptions {
  /** Decides the languages. Without a project the text is taken for English. */
  projectRoot: string | null;
  /** How the prose is told from the markup. */
  syntax: ipc.GrammarSyntax;
  /** Path relative to the project. */
  file: string;
  /** For documents that are in English of no particular kind. */
  dialect?: ipc.GrammarDialect;
}

export function harperLinter(opts: GrammarLinterOptions): Extension {
  /** What the last check found, until CodeMirror has come for it. */
  let found: { doc: Text; marks: Diagnostic[] } | null = null;
  let checks = 0;

  /** The marks for the text as it is now, or nothing if there is no use for them. */
  const check = async (view: EditorView): Promise<Diagnostic[] | null> => {
    let report: ipc.GrammarReport;
    try {
      report = await ipc.grammarCheck(
        opts.projectRoot,
        view.state.doc.toString(),
        opts.file,
        opts.syntax,
        opts.dialect,
      );
    } catch (e) {
      recordError("grammar", `checking ${opts.file} failed`, e);
      return [];
    }
    // The editor remounts (destroying this view) on project/file switch. If
    // this check resolved after that, writing the cross-file grammar store
    // would re-populate an entry the switch just cleared, with another
    // project's diagnostics under a colliding relPath. Skip the write on a
    // detached view.
    if (!view.dom.isConnected) return null;
    const { diagnostics: items, languages, missing, unclear } = report;
    const before = grammarReports().get(opts.file)?.languages;
    setGrammarFileReport({ file: opts.file, items, languages, missing, unclear });
    // All files of a project share them. This compares with the same file only:
    // the main file is read from the editor and by the others from disk, so
    // two files can disagree until it is saved.
    if (before && before.join() !== languages.join()) setTimeout(languagesChanged);
    // Shows what there is so far first.
    if (!report.complete) setTimeout(() => recheckView(view));
    return items.map((d): GrammarCmDiagnostic => {
      const from = lineColToPos(view, d.line, d.col);
      const to = lineColToPos(view, d.endLine, d.endCol);
      return {
        from,
        to,
        severity: d.severity === "warning" ? "warning" : "info",
        message: d.message,
        source: d.source,
        markClass: `cm-lint-${d.kind.toLowerCase()}`,
        issue: d,
        renderMessage: (v) => renderMessage(v, d),
        actions: buildActions(d),
      };
    });
  };

  const lint = linter(
    (view) => {
      const { doc } = view.state;
      const number = ++checks;
      if (found?.doc === doc) {
        const { marks } = found;
        found = null;
        return marks;
      }
      if (!doc.toString().trim()) {
        removeGrammarFileReport(opts.file);
        return [];
      }
      void check(view).then((marks) => {
        if (!marks || number !== checks || view.state.doc !== doc) return;
        found = { doc, marks };
        recheckView(view);
      }).catch((e: unknown) =>
        recordError("grammar", "showing the problems failed", e),
      );
      // CodeMirror waits 200 ms for a linter once another one is done, and then
      // draws without it. A long file takes more, so its marks would go out with
      // every check. They stay until there are new ones.
      return shownMarks(view);
    },
    { delay: DEBOUNCE_MS, needsRefresh: asksForRecheck },
  );
  return [lint, trackCheckedView(opts.file)];
}

function shownMarks(view: EditorView): Diagnostic[] {
  const marks: Diagnostic[] = [];
  forEachDiagnostic(view.state, (d, from, to) => {
    if ("issue" in d) marks.push({ ...d, from, to });
  });
  return marks;
}

function buildActions(d: ipc.GrammarDiagnostic): Action[] {
  const { word } = d;
  // Those for a misspelled word come with the message.
  const replacements = word ? [] : d.replacements.slice(0, 3);
  const actions: Action[] = replacements.map((replacement) => ({
    name: replacementLabel(replacement),
    apply: (v, from, to) => applyReplacement(v, from, to, replacement),
  }));
  if (word) {
    actions.push({ name: t("Add to dictionary"), apply: () => inBackground(addToDictionary(word)) });
  }
  actions.push({ name: t("Ignore"), apply: () => inBackground(ignoreIssue(d)) });
  return actions;
}

function renderMessage(view: EditorView, d: ipc.GrammarDiagnostic): Node {
  const wrap = document.createElement("div");
  wrap.className = "cm-lint-message";
  const family = familyForKind(d.kind);
  const chip = document.createElement("span");
  chip.className = `cm-lint-kind-chip cm-lint-kind-chip--${family}`;
  chip.style.setProperty("--dot", familyMetaForKind(d.kind).cssVar);
  chip.textContent = humanizeKind(d.kind);
  wrap.appendChild(chip);
  wrap.appendChild(document.createTextNode(messageOf(d)));
  if (d.word) wrap.appendChild(renderSuggestions(view, d));
  return wrap;
}

/** Filled in once they are there, as they are only looked for now. */
function renderSuggestions(view: EditorView, d: ipc.GrammarDiagnostic): Node {
  const row = document.createElement("div");
  row.textContent = t("Looking for suggestions…");
  inBackground(suggestionsFor(d).then((suggestions) => {
    if (suggestions.length === 0) {
      row.textContent = t("No suggestions");
      return;
    }
    row.replaceChildren(
      ...suggestions.map((suggestion) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cm-diagnosticAction";
        button.textContent = suggestion;
        button.onclick = () => {
          const live = liveIssues(view).find(({ issue }) => issue === d);
          if (live) applyReplacement(view, live.from, live.to, suggestion);
          view.focus();
        };
        return button;
      }),
    );
  }));
  return row;
}

export function lineColToPos(view: EditorView, line: number, col: number): number {
  const totalLines = view.state.doc.lines;
  const clampedLine = Math.max(1, Math.min(totalLines, line));
  const lineInfo = view.state.doc.line(clampedLine);
  const offset = Math.max(0, col - 1);
  return Math.min(lineInfo.to, lineInfo.from + offset);
}
