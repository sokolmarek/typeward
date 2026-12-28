import type {
  CompileResult,
  EditorAdapter,
  EditorCommand,
  Project,
} from "~/adapters/types";
import { msg } from "~/i18n";
import * as ipc from "~/ipc";
import { currentCompileId, runCompile, runSyncForward } from "~/commands/compile-runner";
import { typstEngine } from "~/stores/settings-store";

const compile = async (project: Project): Promise<CompileResult> =>
  ipc.compileTypst(project, currentCompileId(), typstEngine());

/**
 * Typst compiles natively to PDF — no LaTeX engine required, which is
 * one of its main selling points. tinymist provides LSP completions when
 * present on PATH (wired via the LSP store on project load).
 *
 * The build handler reaches the orchestration through the compile-runner leaf
 * module rather than importing commands/actions directly, keeping the
 * adapter -> actions dependency one-way (actions imports this module for
 * adapterFor).
 */
const commands: EditorCommand[] = [
  {
    id: "typst.compile",
    title: msg("Compile"),
    subtitle: msg("Typeset the project"),
    aliases: ["build", "recompile", "render", "make PDF"],
    shortcut: "Mod+Enter",
    group: msg("Build"),
    scope: "editor",
    when: () => true,
    run: async () => {
      await runCompile();
    },
  },
  {
    id: "typst.syncForward",
    title: msg("Jump to PDF"),
    subtitle: msg("Scroll the preview to the place of the cursor"),
    aliases: ["forward search", "reveal in PDF"],
    shortcut: "Mod+J",
    group: msg("Navigation"),
    scope: "editor",
    when: () => true,
    run: async () => {
      await runSyncForward();
    },
  },
];

export const TypstAdapter: EditorAdapter = {
  languageId: "typst",
  format: "typst",
  compile,
  commands,
};
