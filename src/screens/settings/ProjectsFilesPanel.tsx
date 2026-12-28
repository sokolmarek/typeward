import type { Component } from "solid-js";
import { Show } from "solid-js";
import { notifyError } from "~/components/feedback/Toaster";
import { Button } from "~/components/primitives/Button";
import { t } from "~/i18n";
import { describeIpcError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { isTauriMobile } from "~/lib/platform";
import { projectsRoot, saveProjectsRoot } from "~/stores/settings-store";
import { setShowHiddenFiles, showHiddenFiles } from "~/stores/ui-store";
import {
  enableSpaces,
  enableTags,
  notificationsPanelDefault,
  projectCardWords,
  setEnableSpaces,
  setEnableTags,
  setNotificationsPanelDefault,
  setProjectCardWords,
} from "~/stores/workspace-store";
import { Card, Row, ToggleRow } from "./panel-parts";

/** Middle-ellipsis for long absolute paths so the drive/home prefix and the
 *  leaf folder both stay readable. */
const truncatePathMiddle = (path: string, max = 46): string => {
  if (path.length <= max) return path;
  const head = Math.ceil((max - 1) * 0.4);
  const tail = max - 1 - head;
  return `${path.slice(0, head)}…${path.slice(path.length - tail)}`;
};

export const ProjectsFilesPanel: Component = () => {
  const changeProjectsRoot = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      directory: true,
      defaultPath: projectsRoot() || undefined,
      title: t("Choose the projects folder"),
    });
    if (typeof picked !== "string" || picked.length === 0 || picked === projectsRoot()) {
      return;
    }
    try {
      await saveProjectsRoot(picked);
    } catch (e) {
      notifyError(t("Couldn't change the projects folder"), describeIpcError(e));
    }
  };

  return (
    <div class="space-y-3">
      <Show when={!isTauriMobile()}>
        <Card title={t("Storage")} subtitle={t("Where Typeward keeps your work on this machine.")}>
          <Row
            setting="projects-folder"
            hint={t("New projects are created here. Existing projects stay where they are.")}
          >
            <div class="flex items-center gap-2">
              <span
                class="mono select-text text-xs text-fg-2"
                title={projectsRoot() || undefined}
              >
                {projectsRoot() ? truncatePathMiddle(projectsRoot()) : "…"}
              </span>
              <Button
                variant="secondary"
                size="sm"
                class="h-8"
                onClick={() => inBackground(changeProjectsRoot())}
              >
                {t("Change…")}
              </Button>
            </div>
          </Row>
        </Card>
      </Show>

      <Card title={t("File tree")}>
        <ToggleRow
          setting="hidden-files"
          hint={t("List files whose name starts with a dot, the .typeward folder, and the auxiliary files of a LaTeX compile.")}
          checked={showHiddenFiles()}
          onChange={setShowHiddenFiles}
        />
      </Card>

      <Card title={t("Projects screen")}>
        <ToggleRow
          setting="spaces"
          hint={t("Show the Spaces grouping in the projects sidebar.")}
          checked={enableSpaces()}
          onChange={setEnableSpaces}
        />
        <ToggleRow
          setting="tags"
          hint={t("Show the Tags list in the projects sidebar.")}
          checked={enableTags()}
          onChange={setEnableTags}
        />
        <ToggleRow
          setting="notifications-default"
          hint={t("Show the right-side notifications drawer on every projects-screen visit.")}
          checked={notificationsPanelDefault()}
          onChange={setNotificationsPanelDefault}
        />
        <ToggleRow
          setting="card-words"
          hint={t("Show how many words each project has. Reads the files of every project when the library loads.")}
          checked={projectCardWords()}
          onChange={setProjectCardWords}
        />
      </Card>
    </div>
  );
};
