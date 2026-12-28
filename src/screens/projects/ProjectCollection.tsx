import { Plus } from "lucide-solid";
import type { Accessor, Component, JSX } from "solid-js";
import { For, Show, createMemo } from "solid-js";
import type { Project } from "~/adapters/types";
import { shortcutOf } from "~/commands/registry";
import { KbdHint } from "~/components/primitives/KbdHint";
import { t } from "~/i18n";
import { ProjectCard, ProjectRow } from "./ProjectCard";

interface CardCollectionProps {
  projects: Project[];
  /** Render the New-project affordance (suppressed in the trash view). */
  showNew: boolean;
  /** Trash view — cards/rows dim, hide the deadline editor, and swap the
   *  modified line for "Trashed …". */
  trash: boolean;
  onOpen: (p: Project) => void;
  onNew: () => void;
  onMenu: (p: Project, x: number, y: number) => void;
  onDeadline: (p: Project, x: number, y: number) => void;
}

/**
 * One card or row per project, kept while the project changes: every save and
 * every reading of the library brings new objects, and drawing all cards anew
 * for them takes long with many projects and drops the focus.
 */
const EachProject: Component<{
  projects: Project[];
  children: (project: Accessor<Project>) => JSX.Element;
}> = (props) => {
  const byPath = createMemo(() => new Map(props.projects.map((p) => [p.rootPath, p])));
  return (
    <For each={[...byPath().keys()]}>
      {(path) => props.children(createMemo<Project>((last) => byPath().get(path) ?? last!))}
    </For>
  );
};

export const ProjectGrid: Component<CardCollectionProps> = (props) => (
  <div
    class="grid gap-3"
    style={{
      // auto-FILL, not auto-fit. Both open as many 240px tracks as the row
      // holds; the difference is what happens to the surplus. auto-fit
      // COLLAPSES empty tracks, so the few cards present absorb the whole row:
      // a library with one or two projects rendered them as full-width slabs
      // instead of cards. auto-fill keeps the empty tracks at their 1fr share,
      // which is what pins a card to a card-sized box and lets the collection
      // wrap onto the next line once it outgrows the row. The cost is blank
      // columns on the right when cards do not fill the last row, which is the
      // normal look of a card grid and is preferred to the slab.
      "grid-template-columns": "repeat(auto-fill, minmax(240px, 1fr))",
      "grid-auto-rows": "min-content",
    }}
  >
    <Show when={props.showNew}>
      <NewProjectTile onClick={props.onNew} />
    </Show>
    <EachProject projects={props.projects}>
      {(p) => (
        <ProjectCard
          project={p()}
          trash={props.trash}
          onOpen={() => props.onOpen(p())}
          onMenu={(x, y) => props.onMenu(p(), x, y)}
          onDeadline={(x, y) => props.onDeadline(p(), x, y)}
        />
      )}
    </EachProject>
  </div>
);

export const ProjectList: Component<CardCollectionProps> = (props) => (
  <div class="flex flex-col gap-1.5">
    <Show when={props.showNew}>
      <button
        type="button"
        onClick={props.onNew}
        class="card-glow lift flex items-center gap-3 rounded-md px-3 hover:bg-[var(--color-control-fill)]"
        style={{
          height: "var(--ui-row-lg)",
          background: "var(--color-card-bg-soft)",
          border: "1px dashed var(--color-glass-stroke-strong)",
        }}
      >
        <span class="flex h-6 w-6 items-center justify-center rounded-md accent-grad">
          <Plus size={13} stroke-width={2.4} />
        </span>
        <span class="text-sm font-medium text-fg-1">{t("New project")}</span>
        <span class="ml-auto">
          <KbdHint shortcut={shortcutOf("core.newProject")} size="sm" />
        </span>
      </button>
    </Show>
    <EachProject projects={props.projects}>
      {(p) => (
        <ProjectRow
          project={p()}
          trash={props.trash}
          onOpen={() => props.onOpen(p())}
          onMenu={(x, y) => props.onMenu(p(), x, y)}
          onDeadline={(x, y) => props.onDeadline(p(), x, y)}
        />
      )}
    </EachProject>
  </div>
);

const NewProjectTile: Component<{ onClick: () => void }> = (props) => (
  <button
    type="button"
    onClick={props.onClick}
    class="card-glow flex flex-col items-start justify-between overflow-hidden rounded-xl text-left"
    style={{
      "min-height": "180px",
      background: "var(--color-card-bg-soft)",
      border: "1.5px dashed var(--color-glass-stroke-strong)",
      padding: "var(--ui-pad-card)",
    }}
  >
    <div class="glow-accent flex h-7 w-7 items-center justify-center rounded-md accent-grad">
      <Plus size={16} stroke-width={2.4} />
    </div>
    <div>
      <div class="text-base font-semibold text-fg-1">{t("New project")}</div>
      <div class="mt-0.5 text-xs text-fg-3">{t("template, import, or compose")}</div>
    </div>
    <KbdHint shortcut={shortcutOf("core.newProject")} size="sm" />
  </button>
);

