import type {
  CompileResult,
  EditorAdapter,
  EditorCommand,
  Project,
} from "~/adapters/types";
import { msg } from "~/i18n";
import * as ipc from "~/ipc";
import {
  currentCompileId,
  runCompile,
  runDraftChapter,
  runSyncForward,
} from "~/commands/compile-runner";
import { buildOptionsWire, effectiveBuild } from "~/adapters/latex/build-config";
import { requestFindReferences, requestRenameLabel } from "~/commands/palette-store";

/**
 * Shell-escape is dangerous (arbitrary program execution during compile), so
 * the first time a project asks for it we prompt for a per-machine trust grant
 * (stored in Rust, outside the project). Returns whether the flag may be used.
 */
export const ensureShellEscapeTrust = async (project: Project): Promise<boolean> => {
  const current = await ipc
    .trustGet(project.rootPath, "shell-escape")
    .catch(() => null);
  if (current === "granted") return true;
  if (current === "denied") return false;
  // The confirmation is owned by Rust (trust_set raises a native
  // dialog the renderer can't fabricate, then returns the effective decision) —
  // a renderer-side prompt here would double up and, worse, be forgeable.
  const decision = await ipc
    .trustSet(project.rootPath, "shell-escape", "granted")
    .catch(() => "denied" as const);
  return decision === "granted";
};

const compile = async (
  project: Project,
  opts?: { includeOnly?: string[] },
): Promise<CompileResult> => {
  const eff = effectiveBuild(project);
  if (eff.engine === "texlive-wasm") {
    const { compileWithTexliveWasm } = await import(
      "~/providers/compile/texlive-wasm-provider"
    );
    return compileWithTexliveWasm(project, opts?.includeOnly);
  }
  const wire = buildOptionsWire(eff, opts?.includeOnly);
  // Prompt for shell-escape trust the first time; declining compiles without it
  // rather than erroring.
  if (wire.shellEscape && !(await ensureShellEscapeTrust(project))) wire.shellEscape = false;
  const result = await ipc.compileLatex(project, wire, currentCompileId());
  return wire.includeOnly ? { ...result, chapterOnly: true } : result;
};

/**
 * Adapter-published commands. They're registered with the CommandRegistry
 * when a LaTeX project opens (see commands/boot.ts) and unregistered on close
 * so they don't pollute the palette for other formats.
 *
 * Run handlers reach the orchestration in commands/actions through the
 * compile-runner leaf module rather than importing actions directly — actions
 * imports this module for adapterFor, so a back-import would form a cycle.
 */
const commands: EditorCommand[] = [
  {
    id: "latex.compile",
    title: msg("Compile"),
    subtitle: msg("Typeset the project"),
    aliases: ["build", "recompile", "render", "make PDF", "latexmk"],
    shortcut: "Mod+Enter",
    group: msg("Build"),
    scope: "editor",
    when: () => true,
    run: async () => {
      await runCompile();
    },
  },
  {
    id: "latex.syncForward",
    title: msg("Jump to PDF"),
    subtitle: msg("Scroll the preview to the place of the cursor"),
    aliases: ["forward search", "SyncTeX", "reveal in PDF"],
    shortcut: "Mod+J",
    group: msg("Navigation"),
    scope: "editor",
    when: () => true,
    run: async () => {
      await runSyncForward();
    },
  },
  {
    id: "latex.draftChapter",
    title: msg("Draft this chapter"),
    subtitle: msg("Typeset only the current chapter (\\includeonly), reusing the last full build"),
    aliases: ["compile chapter", "quick preview"],
    group: msg("Build"),
    scope: "editor",
    when: () => true,
    run: async () => {
      await runDraftChapter();
    },
  },
  {
    id: "latex.renameLabel",
    title: msg("Rename label"),
    subtitle: msg("Rename the \\label under the cursor and every \\ref to it across the project"),
    group: msg("Refactor"),
    scope: "editor",
    when: () => true,
    run: () => {
      requestRenameLabel();
    },
  },
  {
    id: "latex.findReferences",
    title: msg("Find references"),
    subtitle: msg("List every \\label / \\ref of the key under the cursor across the project"),
    aliases: ["usages", "cross-reference"],
    group: msg("Refactor"),
    scope: "editor",
    when: () => true,
    run: () => {
      requestFindReferences();
    },
  },
];

/**
 * Phase 1 LatexAdapter. CodeMirror extensions are produced per-file by the
 * editor shell (composing the user's font-size + line-wrap preferences), so
 * the adapter only publishes language identity and its command set.
 */
export const LatexAdapter: EditorAdapter = {
  languageId: "latex",
  format: "latex",
  compile,
  commands,
};
