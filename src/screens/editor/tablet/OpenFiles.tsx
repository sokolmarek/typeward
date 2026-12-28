import { ChevronUp, ListX, SquareX, X } from "lucide-solid";
import type { Component } from "solid-js";
import { For, Show } from "solid-js";
import { t } from "~/i18n";
import { inBackground } from "~/lib/in-background";
import { activeFile, activeIndex, openFiles, setActiveIndex } from "~/stores/editor-store";
import { closeOtherTabs, closeSavedTabs, requestCloseFile } from "../shells/tab-actions";
import { Sheet } from "./Sheet";
import { SheetRow } from "./SheetRow";
import { openPanel, showPanel, togglePanel } from "./state";

const fileName = (relPath: string): string => relPath.split("/").pop() ?? relPath;

/**
 * The file one writes in, and the others beside it. `alone` leaves only their
 * number, for a bar without the room.
 */
export const OpenFiles: Component<{ alone: boolean }> = (props) => {
  const others = () =>
    openFiles()
      .map((file, index) => ({ file, index }))
      .filter(({ file }) => file.path !== activeFile()?.path);
  const nameOf = (relPath: string, dirty: boolean) =>
    dirty ? t("{file}, unsaved changes", { file: relPath }) : relPath;
  return (
    <Show
      when={activeFile()}
      fallback={<span class="truncate px-2 text-sm text-fg-3">{t("No file open")}</span>}
    >
      {(file) => (
        <>
          <button
            type="button"
            data-opens="openFiles"
            aria-haspopup="dialog"
            aria-expanded={openPanel() === "openFiles"}
            aria-label={t("{file}. Show the open files", {
              file: nameOf(file().relPath, file().dirty),
            })}
            onClick={() => togglePanel("openFiles")}
            class="flex h-12 min-w-36 max-w-72 items-center gap-2 rounded-xl border border-glass-stroke px-3 active:bg-[var(--color-control-fill-hover)]"
            classList={{ "flex-shrink-0": !props.alone }}
          >
            <span class="mono min-w-0 truncate text-base font-medium text-fg-1">
              {fileName(file().relPath)}
            </span>
            <Show when={file().dirty}>
              <Dot />
            </Show>
            <Show when={props.alone && others().length > 0}>
              <span class="mono rounded-full bg-[var(--color-control-fill)] px-1.5 text-xs text-fg-2">
                {openFiles().length}
              </span>
            </Show>
            <ChevronUp size={14} class="flex-shrink-0 text-fg-3" />
          </button>
          <Show when={!props.alone}>
            <div data-fit class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
              <For each={others()}>
                {({ file: other, index }) => (
                  <button
                    type="button"
                    aria-label={nameOf(other.relPath, other.dirty)}
                    onClick={() => setActiveIndex(index)}
                    class="mono flex h-12 max-w-56 flex-shrink-0 items-center gap-2 rounded-xl px-3 text-base text-fg-2 active:bg-[var(--color-control-fill-hover)]"
                  >
                    <span class="truncate">{fileName(other.relPath)}</span>
                    <Show when={other.dirty}>
                      <Dot />
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </>
      )}
    </Show>
  );
};

const Dot: Component = () => (
  <span class="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[var(--color-accent-1)]" />
);

/** The open files with what the tabs of the desktop layout offer. */
export const OpenFilesSheet: Component = () => {
  const act = (what: () => void) => () => {
    showPanel(null);
    what();
  };
  return (
    <Sheet
      panel="openFiles"
      label={t("Open files##files that are open")}
      class="bottom-2 left-2 max-h-[70%] w-[416px]"
    >
      <div class="scroll min-h-0 flex-1 overflow-y-auto p-2">
        <For each={openFiles()}>
          {(file, i) => (
            <div
              class="flex items-center rounded-xl"
              classList={{ "bg-[var(--color-control-fill)]": i() === activeIndex() }}
            >
              <button
                type="button"
                aria-current={i() === activeIndex() ? "true" : undefined}
                onClick={act(() => setActiveIndex(i()))}
                class="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl px-3 text-left active:bg-[var(--color-control-fill-hover)]"
              >
                <span class="mono truncate text-base text-fg-1">{file.relPath}</span>
                <Show when={file.dirty}>
                  <Dot />
                </Show>
              </button>
              <button
                type="button"
                aria-label={t("Close {file}", { file: file.relPath })}
                onClick={() => inBackground(requestCloseFile(i()))}
                class="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl text-fg-3 active:bg-[var(--color-control-fill-hover)]"
              >
                <X size={18} />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={openFiles().length > 1}>
        <div class="flex-shrink-0 border-t border-glass-stroke p-2">
          <SheetRow
            icon={SquareX}
            label={t("Close others##other files")}
            onSelect={act(() => inBackground(closeOtherTabs(activeIndex())))}
          />
          <SheetRow
            icon={ListX}
            label={t("Close saved##files without unsaved changes")}
            onSelect={act(closeSavedTabs)}
          />
        </div>
      </Show>
    </Sheet>
  );
};
