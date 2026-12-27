import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { unsavedPrompt } from "~/lib/open-project";

/**
 * Asks what to do with unsaved text before its project makes room for another
 * one. Closing the dialog in any other way counts as Cancel, which changes
 * nothing.
 */
export const UnsavedChangesDialog: Component = () => {
  const title = () => {
    const p = unsavedPrompt();
    if (!p) return "Unsaved changes";
    return p.next
      ? `Save changes before opening ${p.next.name}?`
      : `Save changes before closing ${p.project.name}?`;
  };
  const description = () => {
    const p = unsavedPrompt();
    if (!p) return undefined;
    const files = p.files.length === 1 ? "This file has" : "These files have";
    return `${files} unsaved changes in ${p.project.name}. If you do not save them, they are lost.`;
  };
  return (
    <Dialog
      open={unsavedPrompt() !== null}
      onOpenChange={(open) => {
        if (!open) unsavedPrompt()?.answer("cancel");
      }}
      title={title()}
      description={description()}
      footer={
        <>
          <Button variant="ghost" onClick={() => unsavedPrompt()?.answer("cancel")}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => unsavedPrompt()?.answer("discard")}>
            Don't save
          </Button>
          <Button variant="primary" onClick={() => unsavedPrompt()?.answer("save")}>
            {unsavedPrompt()?.error ? "Try saving again" : "Save"}
          </Button>
        </>
      }
    >
      <Show when={unsavedPrompt()?.error}>
        {(error) => (
          <p role="alert" class="mb-3 select-text break-words text-sm text-[var(--color-err)]">
            Saving failed: {error()}
          </p>
        )}
      </Show>
      <ul class="flex flex-col gap-1.5 text-sm mono">
        <For each={unsavedPrompt()?.files ?? []}>
          {(file) => (
            <li class="glass-inset truncate rounded-md px-2.5 py-1.5 text-fg-1">{file}</li>
          )}
        </For>
      </ul>
    </Dialog>
  );
};
