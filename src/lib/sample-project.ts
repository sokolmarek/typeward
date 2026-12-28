import type { Project, ProjectFormat } from "~/adapters/types";
import { compileActiveProject } from "~/commands/actions";
import { t } from "~/i18n";
import * as ipc from "~/ipc";
import { describeIpcError, ipcErrorText } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { openProject } from "~/lib/open-project";
import { notifyError } from "~/lib/toast";
import { isTrashed, projects, refresh } from "~/stores/projects-store";
import { projectsRoot } from "~/stores/settings-store";

const SAMPLES: Record<ProjectFormat, { template: string; name: string }> = {
  latex: { template: "builtin:latex-sample", name: "LaTeX sample" },
  typst: { template: "builtin:typst-sample", name: "Typst sample" },
};

const MAX_NAMES = 50;

/** The sample in the projects folder, which it is copied to when it is not there. */
async function sampleProject(format: ProjectFormat): Promise<Project> {
  const { template, name } = SAMPLES[format];
  await refresh();
  const isSample = (p: Project) => p.format === format && p.name.replace(/ \d+$/, "") === name;
  const existing = projects().find((p) => isSample(p) && !isTrashed(p));
  if (existing) return existing;
  for (let n = 1; ; n++) {
    try {
      const freeName = n === 1 ? name : `${name} ${n}`;
      const made = await ipc.templateInstantiate(template, projectsRoot(), freeName, {});
      // For the lists of projects outside the library.
      inBackground(refresh());
      return made;
    } catch (e) {
      // The folder of one that is in the trash, or that got another name.
      if (n === MAX_NAMES || !/already exists/i.test(ipcErrorText(e))) throw e;
    }
  }
}

/**
 * Open the sample and compile it, whatever the auto-compile setting says: the
 * finished page is what it is for. Resolves to whether it is open.
 */
export async function openSample(
  format: ProjectFormat,
  go: (route: string) => void,
): Promise<boolean> {
  try {
    const sample = await sampleProject(format);
    const outcome = await openProject(sample.rootPath);
    if (outcome.status === "failed") throw outcome.error;
    if (outcome.status !== "open") return false;
    go(`/editor?path=${encodeURIComponent(sample.rootPath)}`);
    inBackground(compileActiveProject());
    return true;
  } catch (e) {
    notifyError(t("Couldn't open the sample"), describeIpcError(e));
    return false;
  }
}
