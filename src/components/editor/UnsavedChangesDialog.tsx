import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { t, tn } from "~/i18n";
import { unsavedPrompt } from "~/lib/open-project";

/**
 * Asks what to do with unsaved text before its project makes room for another
 * one. Closing the dialog in any other way counts as Cancel, which changes
 * nothing.
 */
export const UnsavedChangesDialog: Component = () => {
  const title = () => {
    const p = unsavedPrompt();
    if (!p) return t("Unsaved changes");
    return p.next
      ? t("Save changes before opening {project}?", { project: p.next.name })
      : t("Save changes before closing {project}?", { project: p.project.name });
  };
  const description = () => {
    const p = unsavedPrompt();
    if (!p) return undefined;
    return tn(
      p.files.length,
      "This file has unsaved changes in {project}. If you do not save them, they are lost.",
      "These files have unsaved changes in {project}. If you do not save them, they are lost.",
      { project: p.project.name },
    );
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
            {t("Cancel")}
          </Button>
          <Button variant="danger" onClick={() => unsavedPrompt()?.answer("discard")}>
            {t("Don't save")}
          </Button>
          <Button variant="primary" onClick={() => unsavedPrompt()?.answer("save")}>
            {unsavedPrompt()?.error ? t("Try saving again") : t("Save")}
          </Button>
        </>
      }
    >
      <Show when={unsavedPrompt()?.error}>
        {(error) => (
          <p role="alert" class="mb-3 select-text break-words text-sm text-[var(--color-err)]">
            {t("Saving failed: {reason}", { reason: error() })}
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
