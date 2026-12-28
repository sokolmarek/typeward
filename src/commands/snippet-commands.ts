import { batch, createEffect, createRoot, on } from "solid-js";
import type { Snippet, SnippetFormat } from "~/ipc";
import { inBackground } from "~/lib/in-background";
import { BUILTIN_SNIPPETS, type BuiltinSnippet } from "~/lib/snippets/builtin";
import { getActiveEditorView } from "~/stores/editor-view-store";
import { loadSnippets, snippetLanguage, snippetsFor, userSnippets } from "~/stores/snippet-store";
import { registerCommand, unregisterCommand } from "./registry";

const KIND: Record<SnippetFormat, string> = {
  latex: "LaTeX snippet",
  typst: "Typst snippet",
  markdown: "Markdown snippet",
  any: "Snippet",
};

const commandId = (snippet: Snippet): string => `snippet.${snippet.id}`;

function register(snippet: BuiltinSnippet): void {
  registerCommand({
    id: commandId(snippet),
    title: snippet.name,
    subtitle: `${KIND[snippet.format]}${snippet.trigger && `, also by typing ${snippet.trigger}`}`,
    group: "Snippets",
    scope: "editor",
    when: () => {
      const lang = snippetLanguage();
      return lang !== null && getActiveEditorView() !== null && snippetsFor(lang).includes(snippet);
    },
    run: async () => {
      const { insertSnippet } = await import("~/lib/snippets/insert");
      const view = getActiveEditorView();
      if (view) insertSnippet(view, snippet);
    },
  });
}

/**
 * A command for every snippet, so that the palette finds it, a shortcut can be
 * given to it, and it can go around a selection, which no trigger can do.
 */
export function installSnippetCommands(): void {
  BUILTIN_SNIPPETS.forEach(register);
  createRoot(() =>
    createEffect(
      on(userSnippets, (snippets, before: readonly Snippet[] | undefined) => {
        batch(() => {
          before?.forEach((s) => unregisterCommand(commandId(s)));
          snippets.forEach(register);
        });
        return snippets;
      }),
    ),
  );
  inBackground(loadSnippets());
}
