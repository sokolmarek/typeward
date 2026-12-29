import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { useNavigate } from "@solidjs/router";
import { PanelLeft, X } from "lucide-solid";
import type { Component } from "solid-js";
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { Project } from "~/adapters/types";
import { requestNewProject_, setRequestNewProject } from "~/commands/palette-store";
import { AmbientBackdrop } from "~/components/layout/AmbientBackdrop";
import { TopBar } from "~/components/layout/TopBar";
import { IconButton } from "~/components/primitives/IconButton";
import { LibrarySidebar } from "~/components/projects/LibrarySidebar";
import { LibraryViewControls } from "~/components/projects/LibraryViewControls";
import { ProjectMenu } from "~/components/projects/ProjectMenu";
import { TagEditorPopover } from "~/components/projects/TagEditorPopover";
import type { LibrarySelection } from "~/components/projects/library-selection";
import { TemplateGallery } from "~/components/templates/TemplateGallery";
import { t, tn } from "~/i18n";
import { compare } from "~/i18n/format";
import { syncStopped } from "~/integrations/cloud/init";
import { readCloudOrigin } from "~/integrations/cloud/registry";
import * as ipc from "~/ipc";
import { dismissBootSplash } from "~/lib/boot-splash";
import { sampleFormat } from "~/lib/compile-readiness";
import { installDismiss } from "~/lib/dismiss";
import { describeIpcError, isOutsideProjectsRootError } from "~/lib/errors";
import { inBackground } from "~/lib/in-background";
import { closeProject } from "~/lib/open-project";
import { isTauriAndroid, isTauriMobile } from "~/lib/platform";
import { openSample } from "~/lib/sample-project";
import { notifyError, notifySuccess } from "~/lib/toast";
import { project as editorProject } from "~/stores/editor-store";
import { isTabletLayout } from "~/stores/layout-mode";
import { setPreviousRoute } from "~/stores/nav-store";
import { openNotifications, toggleNotifications, unreadCount } from "~/stores/notifications-store";
import {
  duplicate,
  error as projectsError,
  isTrashed,
  loading,
  projects,
  refresh,
  remove,
  rename,
  setTrashed,
} from "~/stores/projects-store";
import { compileEngine, projectsRoot } from "~/stores/settings-store";
import { isTabletViewport } from "~/stores/viewport-store";
import {
  defaultSort,
  defaultView,
  notificationsPanelDefault,
  spaces,
} from "~/stores/workspace-store";
import { DeadlinePopover } from "./DeadlinePopover";
import { DeleteConfirmDialog, NameDialog, RestorePromptDialog } from "./dialogs";
import { EmptyLibrary } from "./EmptyStates";
import { pickZipProject } from "./import-zip";
import { LibraryBar, LibraryMoreSheet } from "./LibraryBar";
import { NewProjectDialog } from "./NewProjectDialog";
import { ProjectGrid, ProjectList } from "./ProjectCollection";

const isCloud = (p: Project | null): boolean => p !== null && readCloudOrigin(p) !== null;

/** A project, and where in the window its menu or popover opens. */
type Anchored = { project: Project; x: number; y: number };

const ProjectsScreen: Component = () => {
  const navigate = useNavigate();
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [galleryOpen, setGalleryOpen] = createSignal(false);
  const [openingSample, setOpeningSample] = createSignal(false);
  const [importError, setImportError] = createSignal<string | null>(null);
  // The drawer itself lives at the App root now; entering the library with
  // the persisted default-open preference still opens it.
  if (notificationsPanelDefault()) openNotifications();

  // Session-scoped library filter + search (reset on revisit, matching the
  // palette / focus-mode precedent).
  const [selection, setSelection] = createSignal<LibrarySelection>({ kind: "all" });
  const [search, setSearch] = createSignal("");

  // Below the tablet breakpoint the docked sidebar collapses into a slide-in
  // drawer (NotificationsPanel house pattern: stays mounted, transform +
  // inert while closed) toggled from the toolbar row.
  const [libraryOpen, setLibraryOpen] = createSignal(false);
  const sidebarInDrawer = () => isTabletLayout() || isTabletViewport();
  let libraryDrawerRef: HTMLDivElement | undefined;
  installDismiss(
    () => libraryDrawerRef,
    () => sidebarInDrawer() && libraryOpen(),
    () => setLibraryOpen(false),
    // The toggle's own click would otherwise close + immediately reopen.
    { ignoreSelector: "[data-library-toggle]" },
  );

  // Crossing back to desktop re-docks the sidebar; a drawer left open would
  // strand its scrim over the library.
  createEffect(() => {
    if (!sidebarInDrawer() && libraryOpen()) setLibraryOpen(false);
  });

  // Focus contract (LogsSheet pattern): move into the drawer on open; hand
  // focus back to the toolbar toggle on close — but only when focus is loose
  // (fell to <body> or is still inside the now-inert drawer), so an outside
  // tap that focused something else keeps its target.
  let libraryWasOpen = false;
  createEffect(() => {
    if (!libraryOpen()) {
      if (libraryWasOpen) {
        const active = document.activeElement;
        const focusIsLoose =
          active === document.body ||
          active === null ||
          (libraryDrawerRef instanceof HTMLElement &&
            libraryDrawerRef.contains(active));
        if (focusIsLoose) {
          document
            .querySelector<HTMLElement>("[data-library-toggle]")
            ?.focus();
        }
      }
      libraryWasOpen = false;
      return;
    }
    libraryWasOpen = true;
    requestAnimationFrame(() => {
      libraryDrawerRef?.querySelector<HTMLElement>("button")?.focus();
    });
  });

  // Deleting a space (or a persisted selection pointing at a since-removed one)
  // would otherwise strand the filter on an id with no sidebar row and, if the
  // space had members, silently show a subset with no escape — reset to All.
  createEffect(() => {
    const sel = selection();
    if (sel.kind === "space" && !spaces().some((s) => s.id === sel.id)) {
      setSelection({ kind: "all" });
    }
  });

  // Context menu, tag and deadline popovers, and the rename/duplicate/delete
  // dialogs are all driven from screen-level signals so a single instance serves every card.
  const [menu, setMenu] = createSignal<Anchored | null>(null);
  const [tagEditor, setTagEditor] = createSignal<Anchored | null>(null);
  const [deadlineEditor, setDeadlineEditor] = createSignal<Anchored | null>(null);
  const [renameTarget, setRenameTarget] = createSignal<Project | null>(null);
  const [duplicateTarget, setDuplicateTarget] = createSignal<Project | null>(null);
  const [deleteTarget, setDeleteTarget] = createSignal<Project | null>(null);
  const [restoreTarget, setRestoreTarget] = createSignal<Project | null>(null);

  onMount(() => {
    dismissBootSplash();
    // AppShell prefetches the library as soon as settings resolve — don't
    // stack a second list_projects on top of one already in flight.
    if (!loading()) inBackground(refresh());
  });

  // Projects can change while the Files app is in front.
  if (isTauriAndroid()) {
    const onVisible = () => {
      if (document.visibilityState === "visible") inBackground(refresh());
    };
    document.addEventListener("visibilitychange", onVisible);
    onCleanup(() => document.removeEventListener("visibilitychange", onVisible));
  }

  // Import an EXISTING folder (a manually-copied repo / unzipped project) as a
  // Typeward project — distinct from "New project", which scaffolds a starter.
  const importFolder = async () => {
    setImportError(null);
    // Android gives an app no path to a folder. One that is copied into Typeward
    // in the Files app shows up by itself; everything else arrives as a zip.
    if (isTauriAndroid()) {
      try {
        const project = await pickZipProject(t("Pick the .zip file of a project"));
        if (!project) return;
        await refresh();
        openProject(project);
      } catch (e) {
        setImportError(t("Could not import the zip file: {reason}", { reason: describeIpcError(e) }));
      }
      return;
    }
    const root = projectsRoot();
    const picked = await openFileDialog({
      title: t("Pick a project folder to import"),
      directory: true,
      multiple: false,
      defaultPath: root || undefined,
    });
    if (!picked || typeof picked !== "string") return;
    try {
      const project = await ipc.importProjectFolder(picked);
      await refresh();
      openProject(project);
    } catch (e) {
      setImportError(
        !isOutsideProjectsRootError(e)
          ? t("Could not import folder: {reason}", { reason: describeIpcError(e) })
          : root
            ? t(
                "Import only works for folders inside your projects root ({folder}). Move the folder there first, or use Clone / Overleaf import from New project.",
                { folder: root },
              )
            : t(
                "Import only works for folders inside your projects root. Move the folder there first, or use Clone / Overleaf import from New project.",
              ),
      );
    }
  };

  createEffect(() => {
    if (requestNewProject_()) {
      setDialogOpen(true);
      setRequestNewProject(false);
    }
  });

  const openProject = (project: Project) => {
    navigate(`/editor?path=${encodeURIComponent(project.rootPath)}`);
  };

  const openNew = (project: Project) => {
    // Not every way of making a project adds it to the library, which the
    // project switcher lists as well.
    inBackground(refresh());
    openProject(project);
  };

  // A trashed project can't be opened — clicking one prompts to restore first.
  const handleOpen = (project: Project) => {
    if (isTrashed(project)) setRestoreTarget(project);
    else openProject(project);
  };

  // Soft-trash / restore route through the store. The open project is closed
  // first, which saves its unsaved text and stops its watcher, language server
  // and cloud engine.
  const restoreProject = async (p: Project) => {
    try {
      await setTrashed(p.rootPath, false);
    } catch (e) {
      notifyError(t("Couldn't restore project"), describeIpcError(e));
    }
  };
  const trashProject = async (p: Project) => {
    try {
      if (editorProject()?.rootPath === p.rootPath && !(await closeProject())) return;
      await setTrashed(p.rootPath, true);
      const origin = readCloudOrigin(p);
      const what = origin
        ? t(
            "{name} is in the trash on this device. Its files on the server stay in {path}.",
            { name: p.name, path: origin.remotePath },
          )
        : p.name;
      notifySuccess(t("Moved to trash"), what, {
        label: t("Undo"),
        run: () => inBackground(restoreProject(p)),
      });
    } catch (e) {
      notifyError(t("Couldn't move to trash"), describeIpcError(e));
    }
  };

  // Known tags across the whole library — feeds the tag-editor suggestions.
  // Trashed projects are excluded so restoring is the only way their tags
  // re-surface as suggestions.
  const knownTags = createMemo<string[]>(() => {
    const set = new Set<string>();
    for (const p of projects()) {
      if (isTrashed(p)) continue;
      for (const tag of p.tags ?? []) set.add(tag);
    }
    return Array.from(set).sort(compare);
  });

  const untrashedCount = createMemo(
    () => projects().filter((p) => !isTrashed(p)).length,
  );

  // Single filter → search → sort pipeline replacing the old sortedProjects.
  const visibleProjects = createMemo<Project[]>(() => {
    const sel = selection();
    const q = search().trim().toLowerCase();

    // 0. Trash split — Trashed shows only trashed; every other view excludes it.
    let list = projects().filter((p) => isTrashed(p) === (sel.kind === "trash"));

    // 1. Archive split (non-trash views only) — Archived shows only archived;
    //    every other non-trash view excludes archived.
    if (sel.kind !== "trash")
      list = list.filter((p) => !!p.archived === (sel.kind === "archive"));

    // 2. Selection filter.
    if (sel.kind === "space") list = list.filter((p) => p.space === sel.id);
    else if (sel.kind === "tag")
      list = list.filter((p) => p.tags?.includes(sel.tag));

    // 3. Search — case-insensitive over name, rootFile, tags.
    if (q) {
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.rootFile.toLowerCase().includes(q) ||
          (p.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
      );
    }

    // 4. Sort.
    const sorted = [...list];
    switch (defaultSort()) {
      case "name":
        return sorted.sort((a, b) => compare(a.name, b.name));
      case "name-desc":
        return sorted.sort((a, b) => compare(b.name, a.name));
      case "format":
        return sorted.sort(
          (a, b) => compare(a.format, b.format) || compare(a.name, b.name),
        );
      case "created":
        return sorted.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      case "modified":
        return sorted.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));
      case "deadline":
        return sorted.sort((a, b) => {
          const da = a.deadline ? Date.parse(a.deadline) : Number.POSITIVE_INFINITY;
          const db = b.deadline ? Date.parse(b.deadline) : Number.POSITIVE_INFINITY;
          return da - db || compare(a.name, b.name);
        });
      case "last-opened":
      default:
        // Most-recently-opened first; never-opened projects sink to the bottom.
        return sorted.sort((a, b) => {
          const ta = a.lastOpenedAt ?? Number.NEGATIVE_INFINITY;
          const tb = b.lastOpenedAt ?? Number.NEGATIVE_INFINITY;
          return tb - ta || compare(a.name, b.name);
        });
    }
  });

  const toSettings = () => {
    setPreviousRoute("/projects");
    navigate("/settings");
  };
  const toSample = async () => {
    setOpeningSample(true);
    const probe = isTauriMobile() ? null : await ipc.detectTex().catch(() => null);
    await openSample(sampleFormat(probe, compileEngine()), navigate);
    setOpeningSample(false);
  };

  const openMenu = (project: Project, x: number, y: number) => {
    // As in createContextMenuState: a menu that is open does not move.
    setMenu(null);
    setMenu({ project, x, y });
  };
  /**
   * What an item of the menu does. The menu closes first, which gives the focus
   * back to the card, and a dialog returns it to where it was found.
   */
  const fromMenu = (act: (at: Anchored) => void) => () => {
    const at = menu();
    setMenu(null);
    if (at) act(at);
  };
  /** The same button again closes it. */
  const toggleDeadline = (project: Project, x: number, y: number) =>
    setDeadlineEditor((open) =>
      open?.project.rootPath === project.rootPath ? null : { project, x, y },
    );

  return (
    <div class="no-emoji relative h-full w-full overflow-hidden bg-bg-base">
      <AmbientBackdrop />

      <div class="relative z-10 flex h-full flex-col">
        <Show when={!isTabletLayout()}>
          <TopBar
            notifications={unreadCount()}
            search={{ value: search(), onInput: setSearch }}
            onToggleNotifications={toggleNotifications}
            onOpenSettings={toSettings}
          />
        </Show>

        {/* The sidebar stays pinned to the left edge at every window width;
            the content column fills all remaining width, which the card grid
            spends on more auto-fill columns rather than on wider cards. */}
        <div
          class={`relative flex min-h-0 w-full flex-1 gap-2 p-2 ${
            isTabletLayout() ? "safe-page-top" : "safe-page"
          }`}
        >
          <Show when={!sidebarInDrawer()}>
            <LibrarySidebar
              projects={projects()}
              selection={selection()}
              onSelect={setSelection}
              onNewProject={() => setDialogOpen(true)}
              onImport={() => inBackground(importFolder())}
            />
          </Show>

          <div
            class="flex min-w-0 flex-1 flex-col gap-2"
            // Modal contract while the library drawer is up (mirrors the
            // editor shell's LogsSheet/FilesDrawer): the scrimmed content
            // must leave the tab order, or Tab walks into the grid behind
            // the "modal" drawer.
            aria-hidden={sidebarInDrawer() && libraryOpen()}
            inert={sidebarInDrawer() && libraryOpen()}
          >
            <div class="flex items-end justify-between px-2 pt-3">
              <div>
                <h1 class="text-xl font-semibold tracking-tight text-fg-1">
                  {t("Library")}
                </h1>
                <div class="mono mt-0.5 text-xs text-fg-2">
                  {tn(
                    untrashedCount(),
                    "{n} project · local-first",
                    "{n} projects · local-first",
                  )}
                </div>
              </div>
              <div class="flex items-center gap-1.5">
                <Show when={sidebarInDrawer() && !isTabletLayout()}>
                  <IconButton
                    label={t("Library filters")}
                    variant="control"
                    size="lg"
                    data-library-toggle
                    touchTarget
                    onClick={() => setLibraryOpen((v) => !v)}
                  >
                    <PanelLeft size={15} />
                  </IconButton>
                </Show>
                <LibraryViewControls />
              </div>
            </div>

            <div class="mt-2 flex-1 overflow-auto scroll px-1 pb-2">
              <Show when={importError()}>
                <div class="mb-3 flex items-start justify-between gap-3 rounded-md border border-[var(--color-err)]/40 bg-[var(--color-err)]/10 px-3 py-2 text-sm text-[var(--color-err)]">
                  <span class="select-text">{importError()}</span>
                  <button
                    type="button"
                    onClick={() => setImportError(null)}
                    class="-m-1.5 flex h-7 w-7 pointer-coarse:min-h-11 pointer-coarse:min-w-11 flex-shrink-0 items-center justify-center rounded p-1.5 text-fg-3 hover:text-fg-1"
                    aria-label={t("Dismiss")}
                  >
                    <X size={14} />
                  </button>
                </div>
              </Show>
              <Show when={projectsError()}>
                <div class="mb-3 select-text rounded-md border border-[var(--color-err)]/40 bg-[var(--color-err)]/10 px-3 py-2 text-sm text-[var(--color-err)]">
                  {t("Failed to list projects: {reason}", { reason: projectsError() ?? "" })}
                </div>
              </Show>
              <Show
                when={!loading() || projects().length > 0}
                fallback={
                  <div class="py-10 text-center text-sm text-fg-3">
                    {t("Loading projects…")}
                  </div>
                }
              >
                <Show
                  // A list that could not be read is not an empty library.
                  when={visibleProjects().length === 0 && !projectsError()}
                  fallback={
                    <>
                      <Show
                        when={defaultView() === "cards"}
                        fallback={
                          <ProjectList
                            projects={visibleProjects()}
                            showNew={selection().kind !== "trash"}
                            trash={selection().kind === "trash"}
                            onOpen={handleOpen}
                            onNew={() => setDialogOpen(true)}
                            onMenu={openMenu}
                            onDeadline={toggleDeadline}
                          />
                        }
                      >
                        <ProjectGrid
                          projects={visibleProjects()}
                          showNew={selection().kind !== "trash"}
                          trash={selection().kind === "trash"}
                          onOpen={handleOpen}
                          onNew={() => setDialogOpen(true)}
                          onMenu={openMenu}
                          onDeadline={toggleDeadline}
                        />
                      </Show>
                      <Show when={visibleProjects().length > 0}>
                        <div class="mono py-6 text-center text-xs text-fg-3">
                          {tn(
                            visibleProjects().length,
                            "· end of {n} project ·",
                            "· end of {n} projects ·",
                          )}
                        </div>
                      </Show>
                    </>
                  }
                >
                  <EmptyLibrary
                    projects={projects()}
                    selection={selection()}
                    search={search()}
                    onSelect={setSelection}
                    onClearSearch={() => setSearch("")}
                    start={{
                      onSample: () => inBackground(toSample()),
                      openingSample: openingSample(),
                      onNew: () => setDialogOpen(true),
                      onTemplate: () => setGalleryOpen(true),
                      onImport: () => inBackground(importFolder()),
                    }}
                  />
                </Show>
              </Show>
            </div>
          </div>

          <Show when={sidebarInDrawer()}>
            <Show when={libraryOpen()}>
              <button
                type="button"
                aria-label={t("Close library filters")}
                onClick={() => setLibraryOpen(false)}
                class="absolute inset-0 z-30 bg-[var(--color-overlay-scrim)] backdrop-blur-[1px]"
              />
            </Show>
            <div
              ref={libraryDrawerRef}
              role="dialog"
              aria-modal="true"
              aria-label={t("Library filters")}
              class="absolute bottom-2 left-2 top-2 z-40 overflow-hidden rounded-xl"
              style={{
                width: "280px",
                transition:
                  "transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 200ms ease",
                // `none`, not the identity translateX(0): a lingering
                // transform on the glass sidebar's ancestor keeps a
                // compositing layer alive, the case where WebKit samples the
                // backdrop-filter from the wrong region at rest.
                transform: libraryOpen()
                  ? "none"
                  : "translateX(calc(-100% - 12px))",
                opacity: libraryOpen() ? undefined : "0",
                "pointer-events": libraryOpen() ? "auto" : "none",
                "box-shadow":
                  "var(--shadow-glass-drop), 0 0 0 1px var(--color-glass-stroke)",
              }}
              aria-hidden={!libraryOpen()}
              // Hidden via transform/opacity, so its buttons would still be in
              // the tab order without inert (aria-hidden + focusable is a WCAG
              // failure).
              inert={!libraryOpen()}
            >
              <LibrarySidebar
                width="100%"
                projects={projects()}
                selection={selection()}
                onSelect={(s) => {
                  setSelection(s);
                  setLibraryOpen(false);
                }}
                onNewProject={() => {
                  setLibraryOpen(false);
                  setDialogOpen(true);
                }}
                onImport={() => {
                  setLibraryOpen(false);
                  inBackground(importFolder());
                }}
              />
            </div>
          </Show>
          <Show when={isTabletLayout()}>
            <LibraryMoreSheet
              onImport={() => inBackground(importFolder())}
              onTemplates={() => setGalleryOpen(true)}
            />
          </Show>
        </div>
        <Show when={isTabletLayout()}>
          <LibraryBar
            selection={selection()}
            filtersOpen={libraryOpen()}
            onFilters={() => setLibraryOpen((open) => !open)}
            search={search()}
            onSearch={setSearch}
            onImport={() => inBackground(importFolder())}
            onSettings={toSettings}
            onNew={() => setDialogOpen(true)}
          />
        </Show>
      </div>

      <Show when={menu()}>
        {(m) => (
          <ProjectMenu
            project={m().project}
            x={m().x}
            y={m().y}
            spaces={spaces()}
            onClose={() => setMenu(null)}
            onOpen={fromMenu((at) => openProject(at.project))}
            onRename={fromMenu((at) => setRenameTarget(at.project))}
            onDuplicate={fromMenu((at) => setDuplicateTarget(at.project))}
            onDelete={fromMenu((at) => setDeleteTarget(at.project))}
            onTrash={fromMenu((at) => inBackground(trashProject(at.project)))}
            onRestore={fromMenu((at) => inBackground(restoreProject(at.project)))}
            onEditTags={fromMenu(setTagEditor)}
            onDeadline={fromMenu(setDeadlineEditor)}
          />
        )}
      </Show>

      <Show when={tagEditor()}>
        {(at) => (
          <TagEditorPopover
            project={at().project}
            x={at().x}
            y={at().y}
            suggestions={knownTags()}
            onClose={() => setTagEditor(null)}
          />
        )}
      </Show>

      <Show when={deadlineEditor()} keyed>
        {(d) => (
          <DeadlinePopover
            project={d.project}
            x={d.x}
            y={d.y}
            onClose={() => setDeadlineEditor(null)}
          />
        )}
      </Show>

      <NameDialog
        open={renameTarget() != null}
        title={t("Rename project")}
        description={
          isCloud(renameTarget())
            ? t(
                "Changes the display name on this device only. The folders here and on the server keep their names.",
              )
            : t("Changes the display name only; the folder path is unchanged.")
        }
        initial={renameTarget()?.name ?? ""}
        confirmLabel={t("Rename")}
        onClose={() => setRenameTarget(null)}
        onSubmit={(name) => rename(renameTarget()!.rootPath, name)}
      />

      <NameDialog
        open={duplicateTarget() != null}
        title={t("Duplicate project")}
        description={
          isCloud(duplicateTarget())
            ? t(
                "Copies the project into a new folder under your projects root. The copy stays on this device and does not sync.",
              )
            : t("Copies the project into a new folder under your projects root.")
        }
        initial={duplicateTarget() ? `${duplicateTarget()!.name} copy` : ""}
        confirmLabel={t("Duplicate")}
        onClose={() => setDuplicateTarget(null)}
        onSubmit={async (name) => {
          await duplicate(duplicateTarget()!.rootPath, name);
        }}
      />

      <RestorePromptDialog
        project={restoreTarget()}
        onClose={() => setRestoreTarget(null)}
        onRestoreOpen={async (p) => {
          await setTrashed(p.rootPath, false);
          openProject(p);
        }}
      />

      <DeleteConfirmDialog
        project={deleteTarget()}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async (p) => {
          // Before the folder goes: Windows refuses to move one that a watcher
          // or a language server still has open.
          if (editorProject()?.rootPath === p.rootPath) {
            await closeProject({ ask: false });
            await syncStopped();
          }
          await remove(p.rootPath);
        }}
      />

      <NewProjectDialog
        open={dialogOpen()}
        onClose={() => setDialogOpen(false)}
        onCreated={(p) => {
          setDialogOpen(false);
          openNew(p);
        }}
      />
      <TemplateGallery open={galleryOpen()} onOpenChange={setGalleryOpen} onCreated={openNew} />
    </div>
  );
};

export default ProjectsScreen;

