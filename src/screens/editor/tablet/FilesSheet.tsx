import { ArrowLeft } from "lucide-solid";
import type { Component } from "solid-js";
import { navigateTo } from "~/commands/palette-store";
import { EditorSidebar } from "~/components/editor/EditorSidebar";
import { ProjectSwitcherMenu } from "~/components/editor/ProjectSwitcherMenu";
import { t } from "~/i18n";
import type { ShellProps } from "../shells/layouts";
import { Sheet } from "./Sheet";
import { showPanel } from "./state";

/** The files of the project with search, comments and TODOs, and the way out. */
export const FilesSheet: Component<{ shell: ShellProps }> = (props) => {
  const toLibrary = () => {
    showPanel(null);
    navigateTo("/projects");
  };
  return (
    <Sheet panel="files" label={t("Project files")} dim class="bottom-2 left-2 top-2 w-[416px]">
      <div class="relative z-10 flex h-14 flex-shrink-0 items-center gap-1 border-b border-glass-stroke px-2">
        <button
          type="button"
          onClick={toLibrary}
          class="flex h-11 flex-shrink-0 items-center gap-2 rounded-xl px-3 text-base text-fg-1 active:bg-[var(--color-control-fill-hover)]"
        >
          <ArrowLeft size={20} />
          {t("Library")}
        </button>
        <span class="mx-1 h-6 w-px flex-shrink-0 bg-[var(--color-glass-stroke)]" aria-hidden />
        <ProjectSwitcherMenu onBack={toLibrary} />
      </div>
      <div class="min-h-0 flex-1">
        <EditorSidebar
          inSheet
          tab={props.shell.leftTab}
          setTab={props.shell.setLeftTab}
          outlineCollapsed={props.shell.outlineCollapsed}
          setOutlineCollapsed={props.shell.setOutlineCollapsed}
          onSelectFile={async (relPath) => {
            const opened = await props.shell.onSelectFile(relPath);
            if (opened) showPanel(null);
            return opened;
          }}
        />
      </div>
    </Sheet>
  );
};
