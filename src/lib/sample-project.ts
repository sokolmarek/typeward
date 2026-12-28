import type { Project, ProjectFormat } from "~/adapters/types";
import { compileActiveProject } from "~/commands/actions";
import * as ipc from "~/ipc";
import { latexmkRuns } from "~/lib/compile-readiness";
import { describeIpcError } from "~/lib/errors";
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
async function sampleProject(
  format: ProjectFormat,
  probe: ipc.EngineProbe | null,
): Promise<Project> {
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
      void refresh();
      if (format !== "latex" || !probe?.anyLatexAvailable || latexmkRuns(probe)) return made;
      // Without latexmk a build is one pass, and the citation and the
      // cross-references of the sample come out as question marks.
      await ipc.openProject(made.rootPath); // or its settings may not be changed
      return await ipc.setProjectBuild(made.rootPath, { recipe: "engine-bibtex" });
    } catch (e) {
      // The folder of one that is in the trash, or that got another name.
      if (n === MAX_NAMES || !/already exists/i.test(describeIpcError(e))) throw e;
    }
  }
}

/**
 * Open the sample and compile it, whatever the auto-compile setting says: the
 * finished page is what it is for. `probe` is what compiles on this computer, if
 * that is known. Resolves to whether it is open.
 */
export async function openSample(
  format: ProjectFormat,
  probe: ipc.EngineProbe | null,
  go: (route: string) => void,
): Promise<boolean> {
  try {
    const sample = await sampleProject(format, probe);
    const outcome = await openProject(sample.rootPath);
    if (outcome.status === "failed") throw outcome.error;
    if (outcome.status !== "open") return false;
    go(`/editor?path=${encodeURIComponent(sample.rootPath)}`);
    void compileActiveProject();
    return true;
  } catch (e) {
    notifyError("Couldn't open the sample", describeIpcError(e));
    return false;
  }
}
