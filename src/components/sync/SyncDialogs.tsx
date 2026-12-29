import type { Component } from "solid-js";

import { setSyncDialog, syncDialog, type SyncDialog } from "~/integrations/cloud/core";

import { ConflictResolverDialog } from "./ConflictResolverDialog";
import { MissingFilesDialog } from "./MissingFilesDialog";

/**
 * The dialogs about sync. Mounted at the app root and not beside the badge that
 * opens them, because the editor's focus mode takes the badge away while a toast
 * can still ask for one.
 */
export const SyncDialogs: Component = () => {
  const props = (dialog: SyncDialog) => ({
    get open() {
      return syncDialog() === dialog;
    },
    onOpenChange: (open: boolean) => setSyncDialog(open ? dialog : null),
  });
  return (
    <>
      <ConflictResolverDialog {...props("conflicts")} />
      <MissingFilesDialog {...props("missing-files")} />
    </>
  );
};
