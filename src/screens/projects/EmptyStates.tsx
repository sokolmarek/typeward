import {
  Archive,
  FilePlus2,
  FileText,
  FolderOpen,
  type LucideIcon,
  LayoutTemplate,
  Library,
  SearchX,
  Shapes,
  Tag,
  Trash2,
} from "lucide-solid";
import type { Component, JSX } from "solid-js";
import { Match, Show, Switch } from "solid-js";
import type { Project } from "~/adapters/types";
import { shortcutOf } from "~/commands/registry";
import type { LibrarySelection } from "~/components/projects/library-selection";
import { Button } from "~/components/primitives/Button";
import { KbdHint } from "~/components/primitives/KbdHint";
import { t, tn } from "~/i18n";
import { isTauriAndroid, isTauriMobile } from "~/lib/platform";
import { isTrashed } from "~/stores/projects-store";
import { spaces } from "~/stores/workspace-store";

/** What a new user can start with. */
export interface LibraryStart {
  onSample: () => void;
  /** The sample is being made. */
  openingSample: boolean;
  onNew: () => void;
  onTemplate: () => void;
  onImport: () => void;
}

/**
 * Stands in for the projects when there are none to show. Nothing in the
 * library, nothing found and nothing in this space each need another next step.
 */
export const EmptyLibrary: Component<{
  projects: Project[];
  selection: LibrarySelection;
  search: string;
  onSelect: (selection: LibrarySelection) => void;
  onClearSearch: () => void;
  start: LibraryStart;
}> = (props) => {
  const kept = () => props.projects.filter((p) => !isTrashed(p));
  const kind = () => props.selection.kind;
  const query = () => props.search.trim();
  const showAll = () => props.onSelect({ kind: "all" });
  const space = () => {
    const sel = props.selection;
    return sel.kind === "space" ? (spaces().find((s) => s.id === sel.id)?.name ?? null) : null;
  };
  const tag = () => (props.selection.kind === "tag" ? props.selection.tag : null);
  const searched = () => {
    if (kind() === "all") {
      return t("No project has that in its name, its tags or the name of its main file.");
    }
    if (kind() === "archive") return t("Only the archived projects were searched.");
    if (kind() === "trash") return t("Only the trash was searched.");
    const sel = props.selection;
    if (sel.kind === "tag") {
      return t('Only projects with the tag "{tag}" were searched.', { tag: sel.tag });
    }
    return t('Only the projects in "{space}" were searched.', { space: space() ?? "" });
  };

  return (
    <Switch>
      <Match when={kept().length === 0 && kind() !== "trash"}>
        <FirstSteps
          {...props.start}
          trashed={props.projects.length}
          onShowTrash={() => props.onSelect({ kind: "trash" })}
        />
      </Match>
      <Match when={query() !== ""}>
        <EmptyState
          icon={SearchX}
          title={t('No results for "{query}"', { query: query() })}
          actions={
            <>
              <Button variant="secondary" size="sm" onClick={() => props.onClearSearch()}>
                {t("Clear search")}
              </Button>
              <Show when={kind() !== "all"}>
                <Button variant="secondary" size="sm" onClick={showAll}>
                  {t("Search all projects")}
                </Button>
              </Show>
            </>
          }
        >
          {searched()}
        </EmptyState>
      </Match>
      <Match when={kind() === "trash"}>
        <EmptyState icon={Trash2} title={t("Trash is empty")}>
          {t("Projects you move to the trash can be restored or deleted permanently.")}
        </EmptyState>
      </Match>
      <Match when={kind() === "archive"}>
        <EmptyState icon={Archive} title={t("No archived projects")}>
          {t(
            "Archive a project you are done with from its menu. It keeps its folder and leaves the other lists.",
          )}
        </EmptyState>
      </Match>
      <Match when={space()}>
        {(name) => (
          <EmptyState
            icon={Shapes}
            title={t('No projects in "{space}"', { space: name() })}
            actions={<ShowAll onClick={showAll} />}
          >
            {t(
              "To put one here, open the menu of a project and choose this space under Move to space.",
            )}
          </EmptyState>
        )}
      </Match>
      <Match when={tag() !== null}>
        <EmptyState
          icon={Tag}
          title={t('No projects with the tag "{tag}"', { tag: tag() ?? "" })}
          actions={<ShowAll onClick={showAll} />}
        >
          {t("To add a tag, open the menu of a project and choose Edit tags.")}
        </EmptyState>
      </Match>
      {/* What is left is a library where every project is archived. */}
      <Match when={kept().length > 0}>
        <EmptyState
          icon={Archive}
          title={t("All your projects are archived")}
          actions={
            <>
              <Button variant="secondary" size="sm" onClick={() => props.start.onNew()}>
                {t("New project")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => props.onSelect({ kind: "archive" })}
              >
                {t("Show archived projects")}
              </Button>
            </>
          }
        >
          {t("Projects you work on appear here.")}
        </EmptyState>
      </Match>
    </Switch>
  );
};

const ShowAll: Component<{ onClick: () => void }> = (props) => (
  <Button variant="secondary" size="sm" onClick={() => props.onClick()}>
    {t("Show all projects")}
  </Button>
);

const EmptyState: Component<{
  icon: LucideIcon;
  title: string;
  children: JSX.Element;
  actions?: JSX.Element;
}> = (props) => (
  <div class="flex flex-col items-center gap-3 px-4 py-16 text-center">
    <div
      class="flex h-12 w-12 items-center justify-center rounded-2xl"
      style={{ background: "var(--color-control-fill)" }}
      aria-hidden="true"
    >
      <props.icon size={20} class="text-fg-2" />
    </div>
    <div class="max-w-[420px]">
      <h2 class="m-0 break-words text-base font-semibold text-fg-1">{props.title}</h2>
      <p class="m-0 mt-1 text-sm leading-relaxed text-fg-2">{props.children}</p>
    </div>
    <Show when={props.actions}>
      <div class="flex flex-wrap justify-center gap-2">{props.actions}</div>
    </Show>
  </div>
);

const FirstSteps: Component<
  LibraryStart & {
    /** Projects in the trash, which are all there are. */
    trashed: number;
    onShowTrash: () => void;
  }
> = (props) => (
  <div class="mx-auto flex max-w-[600px] flex-col px-2 py-12">
    <div class="flex flex-col items-center text-center">
      <div
        class="flex h-12 w-12 items-center justify-center rounded-2xl"
        style={{ background: "var(--color-control-fill)" }}
        aria-hidden="true"
      >
        <Library size={20} class="text-fg-2" />
      </div>
      <h2 class="m-0 mt-3 text-lg font-semibold tracking-tight text-fg-1">
        {t("Your documents will be here")}
      </h2>
      <p class="m-0 mt-1 max-w-[460px] text-sm leading-relaxed text-fg-2">
        {isTauriMobile()
          ? t(
              "Each project is a folder on this tablet with a LaTeX or Typst document, its figures and its sources.",
            )
          : t(
              "Each project is a folder on this computer with a LaTeX or Typst document, its figures and its sources.",
            )}
      </p>
    </div>
    <div class="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2">
      <Step
        icon={FileText}
        label={t("Open the sample")}
        note={t("A finished page to look at and change")}
        primary
        busy={props.openingSample}
        onClick={() => props.onSample()}
      />
      <Step
        icon={FilePlus2}
        label={t("New project")}
        note={t("Start with an empty document")}
        shortcut={shortcutOf("core.newProject")}
        onClick={() => props.onNew()}
      />
      <Step
        icon={LayoutTemplate}
        label={t("Start from a template")}
        note={t("An article, a conference paper or slides")}
        onClick={() => props.onTemplate()}
      />
      <Step
        icon={FolderOpen}
        label={isTauriAndroid() ? t("Import a zip file") : t("Open a folder")}
        note={
          isTauriAndroid()
            ? t("A project from another device or from Overleaf")
            : t("A document that is already in your projects folder")
        }
        onClick={() => props.onImport()}
      />
    </div>
    <Show when={props.trashed > 0}>
      <p class="m-0 mt-4 text-center text-sm text-fg-2">
        {tn(props.trashed, "One project is in the trash.", "{n} projects are in the trash.")}{" "}
        <button
          type="button"
          onClick={() => props.onShowTrash()}
          class="rounded font-medium text-fg-1 underline underline-offset-2 hover:no-underline"
        >
          {t("Show the trash")}
        </button>
      </p>
    </Show>
  </div>
);

const Step: Component<{
  icon: LucideIcon;
  label: string;
  note: string;
  shortcut?: string;
  primary?: boolean;
  busy?: boolean;
  onClick: () => void;
}> = (props) => (
  <button
    type="button"
    onClick={() => props.onClick()}
    disabled={props.busy}
    aria-busy={props.busy ? true : undefined}
    class={`flex items-start gap-3 rounded-lg border p-3 text-left hover:bg-[var(--color-control-fill)] disabled:cursor-progress ${
      props.primary
        ? "border-transparent bg-[var(--color-selection-bg)] shadow-[0_0_0_1.5px_var(--color-accent-1)]"
        : "border-glass-stroke bg-[var(--color-card-bg-soft)]"
    }`}
  >
    <props.icon size={16} class="mt-0.5 flex-shrink-0 text-fg-2" aria-hidden="true" />
    <span class="min-w-0 flex-1">
      <span class="flex items-center justify-between gap-2 text-base font-medium text-fg-1">
        {props.busy ? t("Opening the sample…") : props.label}
        <KbdHint shortcut={props.shortcut} />
      </span>
      <span class="mt-0.5 block text-sm leading-snug text-fg-2">{props.note}</span>
    </span>
  </button>
);
