import { AlertTriangle } from "lucide-solid";
import type { Component } from "solid-js";
import { Show } from "solid-js";

import { askAboutDiskConflict, saveOpenFile } from "~/commands/actions";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "~/components/primitives/Tooltip";
import { STATUS_ITEM } from "./status-item";
import { describeIpcError } from "~/lib/errors";
import { notifyError } from "~/lib/toast";
import { activeFile, openFiles, project, type OpenFile } from "~/stores/editor-store";

const blocked = (f: OpenFile | null): boolean => !!f && !!(f.saveError || f.diskConflict);

/**
 * Status-bar notice that autosave cannot save a file, shown until it is saved.
 * The toast about it is gone once closed, while the user may go on writing for
 * an hour. A background tab counts too: nothing else on screen mentions it.
 */
export const SaveStateIndicator: Component = () => {
  const file = (): OpenFile | undefined => {
    const active = activeFile();
    return active && blocked(active) ? active : openFiles().find(blocked);
  };
  const reason = (f: OpenFile): string =>
    f.diskConflict === "deleted"
      ? "It was deleted on disk. Select to decide what to do with it."
      : f.diskConflict
        ? "It also changed on disk. Select to choose which version to keep."
        : `Select to try again. ${f.saveError}`;
  const resolve = (f: OpenFile): void => {
    const p = project();
    if (!p) return;
    if (f.diskConflict) {
      askAboutDiskConflict(f);
      return;
    }
    void saveOpenFile(p, f).catch((e) =>
      notifyError(`Couldn't save "${f.relPath}"`, describeIpcError(e)),
    );
  };
  return (
    <Show when={file()}>
      {(f) => (
        <Tooltip>
          <TooltipTrigger
            as="button"
            type="button"
            onClick={() => resolve(f())}
            class={`${STATUS_ITEM} text-[var(--color-err)]`}
          >
            <AlertTriangle size={12} />
            <span class="max-w-[220px] truncate">Not saved: {f().relPath}</span>
          </TooltipTrigger>
          <TooltipContent>{reason(f())}</TooltipContent>
        </Tooltip>
      )}
    </Show>
  );
};
