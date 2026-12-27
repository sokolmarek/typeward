/**
 * CodeMirror 6 linter extension backed by Harper (Rust, in-process).
 *
 * Built on `@codemirror/lint` — the same primitive the LSP diagnostics use. We
 * debounce 400ms after typing pauses so the IPC isn't hammered mid-thought.
 * Each Harper diagnostic becomes a CM6 `Diagnostic` carrying:
 *  - a per-kind `markClass` (`cm-lint-<kind>`) so spelling / grammar / style
 *    underlines can be styled differently (see the theme CSS);
 *  - a kind chip prepended to the tooltip message;
 *  - up to three one-click replacement actions, plus "Add to dictionary"
 *    (spelling only) and "Ignore this lint".
 *
 * Every pass also mirrors its raw results into `grammar-store` so the Logs
 * panel's Grammar tab can show a cross-file view.
 *
 * Adapter wiring: LatexAdapter / TypstAdapter include this linter in
 * `cmExtensions()` only when `settings.integrations.grammar.enabled` is true.
 */

import { linter, type Action } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

import * as ipc from "~/ipc";
import { setGrammarFileDiagnostics } from "~/stores/grammar-store";
import {
  addToDictionary,
  applyReplacement,
  asksForRecheck,
  ignoreIssue,
  replacementLabel,
  trackCheckedView,
  type GrammarCmDiagnostic,
} from "./issues";
import { familyForKind, familyMetaForKind, humanizeKind } from "./kinds";

const DEBOUNCE_MS = 400;

export interface GrammarLinterOptions {
  /** Which Harper parser masks the markup (plain / markdown / latex / typst). */
  syntax: ipc.GrammarSyntax;
  /** Forwarded to the Rust side; populates Diagnostic.file. */
  file: string;
  /** English dialect (BCP-47); defaults to American on the Rust side. */
  dialect?: ipc.GrammarDialect;
}

export function harperLinter(opts: GrammarLinterOptions): Extension {
  const lint = linter(
    async (view) => {
      const text = view.state.doc.toString();
      if (!text.trim()) {
        setGrammarFileDiagnostics(opts.file, []);
        return [];
      }
      let raw: ipc.GrammarDiagnostic[];
      try {
        raw = await ipc.grammarCheck(text, opts.file, opts.syntax, opts.dialect);
      } catch {
        return [];
      }
      // The editor remounts (destroying this view) on project/file switch. If
      // this check resolved after that, writing the cross-file grammar store
      // would re-populate an entry the switch just cleared — with another
      // project's diagnostics under a colliding relPath. Skip the write on a
      // detached view.
      if (!view.dom.isConnected) return [];
      setGrammarFileDiagnostics(opts.file, raw);
      return raw.map((d): GrammarCmDiagnostic => {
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
          renderMessage: () => renderMessage(d),
          actions: buildActions(d),
        };
      });
    },
    { delay: DEBOUNCE_MS, needsRefresh: asksForRecheck },
  );
  return [lint, trackCheckedView];
}

function buildActions(d: ipc.GrammarDiagnostic): Action[] {
  const actions: Action[] = d.replacements.slice(0, 3).map((replacement) => ({
    name: replacementLabel(replacement),
    apply: (v, from, to) => applyReplacement(v, from, to, replacement),
  }));
  const { word } = d;
  if (word) {
    actions.push({ name: "Add to dictionary", apply: () => void addToDictionary(word) });
  }
  actions.push({ name: "Ignore", apply: () => void ignoreIssue(d) });
  return actions;
}

function renderMessage(d: ipc.GrammarDiagnostic): Node {
  const wrap = document.createElement("div");
  wrap.className = "cm-lint-message";
  const family = familyForKind(d.kind);
  const chip = document.createElement("span");
  chip.className = `cm-lint-kind-chip cm-lint-kind-chip--${family}`;
  chip.style.setProperty("--dot", familyMetaForKind(d.kind).cssVar);
  chip.textContent = humanizeKind(d.kind);
  wrap.appendChild(chip);
  wrap.appendChild(document.createTextNode(d.message));
  return wrap;
}

export function lineColToPos(view: EditorView, line: number, col: number): number {
  const totalLines = view.state.doc.lines;
  const clampedLine = Math.max(1, Math.min(totalLines, line));
  const lineInfo = view.state.doc.line(clampedLine);
  const offset = Math.max(0, col - 1);
  return Math.min(lineInfo.to, lineInfo.from + offset);
}
