import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  Bell,
  FileQuestion,
  Folder,
  Play,
  Settings as SettingsIcon,
  Square,
} from "lucide-solid";
import {
  notifOpen,
  toggleNotifications,
  unreadCount,
} from "~/stores/notifications-store";
import { HistoryMenu } from "~/components/editor/HistoryMenu";
import { LayoutMenu } from "~/components/editor/LayoutMenu";
import { inBackground } from "~/lib/in-background";
import { perfDiscard, perfMark } from "~/lib/perf-marks";
import { ProjectSwitcherMenu } from "~/components/editor/ProjectSwitcherMenu";
import { SyncStatusBadge } from "~/components/sync/SyncStatusBadge";
import type { Component } from "solid-js";
import {
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
} from "solid-js";
import { AmbientBackdrop } from "~/components/layout/AmbientBackdrop";
import { PaletteButton } from "~/components/layout/PaletteButton";
import { IconButton } from "~/components/primitives/IconButton";
import { Glass } from "~/components/glass/Glass";
import { Button } from "~/components/primitives/Button";
import { ConvertEncodingDialog } from "~/components/editor/ConvertEncodingDialog";
import { RecoveryDialog } from "~/components/editor/RecoveryDialog";
import { errorText, notifyError } from "~/components/feedback/Toaster";
import {
  dismissOrphanSnapshots,
  fileToConvert,
  openProject,
  openProjectFile,
  orphanSnapshots,
  restoreSnapshots,
  setFileToConvert,
  tabsReady,
} from "~/lib/open-project";
import {
  activeFile,
  clearGotoSource,
  compileState,
  gotoSourceIntent,
  project,
} from "~/stores/editor-store";
import {
  getActiveEditorView,
  setCursorLine,
  setCursorToProblem,
  setSelectionRange,
  showOpenFile,
} from "~/stores/editor-view-store";
import {
  activePane,
  isTabletViewport,
  logsSheetOpen,
  paneTier,
  touchAffordances,
} from "~/stores/viewport-store";
import { isTauriMobile } from "~/lib/platform";
import { TextShell } from "./shells/text-shell";
import { DropImport } from "~/components/editor/DropImport";
import { previewKindForFile } from "~/adapters/languages";
import {
  adapterFor,
  cancelActiveCompile,
  compileActiveProject,
  openSettings,
} from "~/commands/actions";
import {
  registerAdapterCommands,
  unregisterAdapterCommands,
} from "~/commands/boot";
import {
  COMPILE_COMMAND_IDS,
  registerCommand,
  shortcutOf,
  unregisterCommand,
} from "~/commands/registry";
import { WORKSPACE_COMMANDS } from "~/commands/workspace-commands";
import {
  editorLayout,
  focusMode,
  previewDetached,
  previewMode,
  requestTabAction,
} from "~/stores/ui-store";

/** The project in a `/editor?path=` route. */
const routePath = (path: unknown): string | null =>
  typeof path === "string" && path !== "" ? path : null;

const EditorScreen: Component = () => {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  // Whether this visit may show the open project. It outlives the screen, so on
  // the way from the library to another project it is still the previous one,
  // which must not flash up while the requested one opens.
  const [attached, setAttached] = createSignal(false);
  let left = false;
  onCleanup(() => {
    left = true;
  });

  /** Undo a navigation that led nowhere: back to the project, or the library. */
  const turnBack = () => {
    const open = project();
    navigate(
      attached() && open
        ? `/editor?path=${encodeURIComponent(open.rootPath)}`
        : "/projects",
      { replace: true },
    );
  };

  const show = async (path: string | null) => {
    const open = project();
    // A bare /editor means whatever is open.
    if (open && (path === null || path === open.rootPath)) setAttached(true);
    if (path === null) return;
    if (!attached() || path !== open?.rootPath) perfMark("project-open");
    const outcome = await openProject(path).catch((error: unknown) => ({
      status: "failed" as const,
      error,
    }));
    if (left || outcome.status === "superseded") return;
    if (outcome.status === "open") {
      setAttached(true);
      return;
    }
    perfDiscard("project-open");
    if (outcome.status === "failed") {
      console.error("Failed to open project", outcome.error);
      notifyError("Couldn't open project", errorText(outcome.error));
    } else if (outcome.status === "trashed") {
      notifyError(
        "Project is in the trash",
        "Restore it from the library to open it.",
      );
    }
    turnBack();
  };

  createEffect(() => {
    const path = routePath(params.path);
    untrack(() => inBackground(show(path)));
  });

  // The adapter's commands serve the palette and Mod+Enter, so they exist only
  // while the editor is on screen.
  createEffect(
    on(
      createMemo(() => (attached() ? (project()?.format ?? null) : null)),
      () => {
        const p = project();
        if (!attached() || !p) return;
        const adapter = adapterFor(p);
        registerAdapterCommands(adapter);
        for (const cmd of WORKSPACE_COMMANDS) registerCommand(cmd);
        onCleanup(() => {
          unregisterAdapterCommands(adapter);
          for (const cmd of WORKSPACE_COMMANDS) unregisterCommand(cmd.id);
        });
      },
    ),
  );

  // macOS File > Close Tab (Cmd+W): the NSMenu accelerator swallows the
  // keystroke before the webview ever sees it, so lib.rs emits an event
  // instead. Route it like the Mod+W command — close the active tab when one
  // exists, otherwise fall through to the window-close guard.
  let unlistenCloseTab: (() => void) | undefined;
  let closeTabDisposed = false;
  inBackground(async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlistenCloseTab = await listen("menu:close-tab", () => {
        if (activeFile()) {
          requestTabAction("close");
          return;
        }
        inBackground(async () => {
          try {
            const { getCurrentWindow } = await import("@tauri-apps/api/window");
            // close(), not destroy() — onCloseRequested must get its prompt.
            await getCurrentWindow().close();
          } catch {
            /* non-Tauri context */
          }
        });
      });
      if (closeTabDisposed) {
        unlistenCloseTab();
        unlistenCloseTab = undefined;
      }
    } catch {
      /* non-Tauri context — no native menu to listen to */
    }
  });
  onCleanup(() => {
    closeTabDisposed = true;
    unlistenCloseTab?.();
  });

  // Taskbar / Alt-Tab / Dock legibility: a permanent "Typeward" title makes
  // every window indistinguishable. Purely cosmetic, so failures (non-Tauri
  // context) are swallowed.
  const setWindowTitle = (title: string) => {
    inBackground(async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().setTitle(title);
      } catch {
        /* title is cosmetic */
      }
    });
  };
  // Derive the title through a memo so the setTitle IPC fires only when the
  // string actually changes — `activeFile()` re-derives on every keystroke
  // (the buffer content lives in it), and calling setTitle per keystroke is a
  // needless IPC round-trip.
  const windowTitle = createMemo(() => {
    const p = project();
    if (!p) return "Typeward";
    const fileName = activeFile()?.relPath.split(/[\\/]/).pop();
    return fileName ? `${fileName} – ${p.name} – Typeward` : `${p.name} – Typeward`;
  });
  createEffect(() => setWindowTitle(windowTitle()));
  onCleanup(() => setWindowTitle("Typeward"));

  // Jump requests (inverse search, references, "Open with Typeward"). They wait
  // for the tabs, or a restored tab would open over the requested file.
  createEffect(() => {
    const intent = gotoSourceIntent();
    if (!intent || !attached() || !tabsReady()) return;
    if (intent.rootPath !== project()?.rootPath) return;
    clearGotoSource();
    untrack(() => {
      // The editor of the file being left is about to be hidden, and the focus
      // in it would be lost.
      const wasEditing = !!document.activeElement?.closest(".cm-content");
      inBackground(async () => {
        if (!(await openProjectFile(intent.relPath))) return;
        // By now the editor of the file is mounted and registered as active,
        // unless the user has already moved to another tab.
        if (activeFile()?.relPath !== intent.relPath) return;
        showOpenFile(() => {
          if (intent.range) setSelectionRange(intent.range.from, intent.range.to);
          else if (intent.problem) setCursorToProblem(intent.problem);
          else if (intent.line !== null) setCursorLine(intent.line);
          if (wasEditing) getActiveEditorView()?.focus();
        });
      });
    });
  });

  // A project that opens, or comes back from Settings, is there to be written
  // in. Nothing has the focus then, because the card or button that led here is
  // gone. On a tablet it would bring up the keyboard unasked.
  createEffect(
    on(
      () => attached() && tabsReady() && project()?.rootPath,
      (root) => {
        if (!root || isTauriMobile()) return;
        // The editor mounts in the same round of effects, after this one.
        queueMicrotask(() => {
          const { activeElement } = document;
          if (!activeElement || activeElement === document.body) getActiveEditorView()?.focus();
        });
      },
    ),
  );

  return (
    <div class="no-emoji relative h-full w-full overflow-hidden bg-bg-base">
      {/* Always-mounted compile live region: the status bar (the visible
          status) unmounts in focus mode, which would silence compile
          announcements for assistive tech — this one never unmounts. */}
      <div role="status" class="sr-only">
        {compileState() === "compiling"
          ? "Compiling"
          : compileState() === "ok"
            ? "Compile succeeded"
            : compileState() === "error"
              ? "Compile failed"
              : ""}
      </div>
      <AmbientBackdrop />
      <Switch>
        <Match when={!(attached() && project()) && routePath(params.path)}>
          {(path) => (
            <OpeningProject
              name={path().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? ""}
            />
          )}
        </Match>
        <Match when={!project()}>
          <NoProject onBack={() => navigate("/projects")} />
        </Match>
        <Match when={project()}>
          {/* Drag-and-drop file import for the open project (self-contained;
              owns its own listeners + overlay). */}
          <DropImport />
          <div class="relative z-10 flex h-full flex-col">
            <Show when={!focusMode()}>
              {/* The tablet LogsSheet is aria-modal; the bar above it must
                  leave the tab order while the sheet is open (layout-neutral
                  wrapper — the flex column has no gap). */}
              <div inert={isTabletViewport() && logsSheetOpen()} aria-hidden={isTabletViewport() && logsSheetOpen()}>
              <EditorTopBar
                onBack={() => navigate("/projects")}
                onSettings={() => openSettings()}
              />
              </div>
            </Show>
            <div class="safe-page flex min-h-0 flex-1 gap-2 p-2">
              <TextShell onSelectFile={openProjectFile} />
            </div>
          </div>
          <RecoveryDialog
            projectRoot={project()!.rootPath}
            open={orphanSnapshots().length > 0}
            orphans={orphanSnapshots()}
            onClose={dismissOrphanSnapshots}
            onRestore={restoreSnapshots}
          />
          <ConvertEncodingDialog
            projectRoot={project()!.rootPath}
            relPath={fileToConvert()}
            onClose={() => setFileToConvert(null)}
          />
        </Match>
      </Switch>
    </div>
  );
};

// =================================================================
// 44px Top bar — ported from design_files/old/Editor.html (line 6992+)
// =================================================================

/** The preview has the compile button, wherever the preview has its toolbar. */
const pdfToolbarOnScreen = (): boolean => {
  if (paneTier() === "one" && activePane() !== "preview") return false;
  if (paneTier() === "three" && editorLayout() === "editor") return false;
  if (previewDetached()) return false;
  const file = activeFile();
  return (
    previewMode() !== "pdf" || !file || previewKindForFile(file.relPath) !== "markdown"
  );
};

const CompileButton: Component = () => {
  const running = () => compileState() === "compiling";
  return (
    <IconButton
      label={running() ? "Stop compiling" : "Compile"}
      shortcut={running() ? undefined : shortcutOf(...COMPILE_COMMAND_IDS)}
      size="lg"
      touchTarget
      onClick={() => inBackground(running() ? cancelActiveCompile() : compileActiveProject())}
      style={{ color: running() ? "var(--color-err)" : "var(--color-accent-1)" }}
    >
      <Show when={running()} fallback={<Play class="ui-icon-chrome" />}>
        <Square class="ui-icon-chrome" />
      </Show>
    </IconButton>
  );
};

const EditorTopBar: Component<{
  onBack: () => void;
  onSettings: () => void;
}> = (props) => {
  const unsaved = () => activeFile()?.dirty === true;

  return (
    <div
      class={`glass safe-bar relative z-20 flex flex-shrink-0 items-center border-b border-glass-stroke px-3 ${
        touchAffordances() ? "h-[52px]" : "h-[44px]"
      }`}
      style={{ background: "var(--color-topbar-bg)" }}
    >
      <ProjectSwitcherMenu onBack={props.onBack} />

      <div class="flex min-w-0 flex-1 items-center justify-center gap-2.5 px-2">
        <PaletteButton
          label="Search files and commands…"
          class={`w-full max-w-[420px] rounded-md ${touchAffordances() ? "h-9" : "h-7"}`}
        />
        <Show when={activeFile()}>
          <div class="flex flex-shrink-0 items-center gap-1.5 text-xs text-fg-3">
            <span class="relative flex h-1.5 w-1.5">
              {/* Pulse only while unsaved — a perpetual animation keeps the
                  compositor from ever reaching idle for the whole session. */}
              <span
                class={`${unsaved() ? "pulse " : ""}absolute inset-0 rounded-full`}
                style={{ background: unsaved() ? "var(--color-warn)" : "var(--color-ok)" }}
              />
              <span
                class="absolute inset-0 rounded-full opacity-30"
                style={{
                  background: unsaved() ? "var(--color-warn)" : "var(--color-ok)",
                  transform: "scale(1.6)",
                }}
              />
            </span>
            <span>{unsaved() ? "Unsaved" : "Saved"}</span>
          </div>
        </Show>
      </div>

      <div class={`flex flex-shrink-0 items-center ${touchAffordances() ? "" : "gap-2"}`}>
        <Show when={!pdfToolbarOnScreen()}>
          <CompileButton />
        </Show>
        <SyncStatusBadge />
        <HistoryMenu />
        <LayoutMenu />
        <IconButton
          label="Notifications"
          size="lg"
          touchTarget
          data-notif-toggle
          aria-expanded={notifOpen()}
          onClick={toggleNotifications}
          class="relative"
          style={{ color: "var(--color-fg-2)" }}
        >
          <Bell class="ui-icon-chrome" style={{ opacity: 0.85 }} />
          <Show when={unreadCount() > 0}>
            <span
              class="mono absolute -right-0.5 -top-0.5 rounded-full px-1 text-xs"
              style={{
                background: "color-mix(in srgb, var(--color-err) 18%, transparent)",
                color: "var(--color-err)",
              }}
            >
              {unreadCount()}
            </span>
          </Show>
        </IconButton>
        <IconButton
          label="Settings"
          shortcut={shortcutOf("core.openSettings")}
          size="lg"
          touchTarget
          onClick={props.onSettings}
          style={{ color: "var(--color-fg-2)" }}
        >
          <SettingsIcon class="ui-icon-chrome" style={{ opacity: 0.85 }} />
        </IconButton>
      </div>
    </div>
  );
};

const OpeningProject: Component<{ name: string }> = (props) => (
  <div class="relative z-10 flex h-full items-center justify-center p-8">
    <Glass class="flex w-[440px] max-w-full flex-col items-center gap-3 p-6 text-center">
      <div class="flex h-10 w-10 items-center justify-center rounded-full bg-glass-fill">
        <Folder size={20} class="text-fg-3" />
      </div>
      <h2 class="text-base font-semibold text-fg-1">
        Opening {props.name || "project"}…
      </h2>
    </Glass>
  </div>
);

const NoProject: Component<{ onBack: () => void }> = (props) => (
  <div class="relative z-10 flex h-full items-center justify-center p-8">
    <Glass class="flex w-[440px] max-w-full flex-col items-center gap-3 p-6 text-center">
      <div class="flex h-10 w-10 items-center justify-center rounded-full bg-glass-fill">
        <FileQuestion size={20} class="text-fg-3" />
      </div>
      <h2 class="text-base font-semibold text-fg-1">No project open</h2>
      <p class="text-sm text-fg-3">
        Pick a project from the Projects screen to start editing.
      </p>
      <Button variant="primary" size="md" onClick={props.onBack}>
        Open Projects
      </Button>
    </Glass>
  </div>
);

export default EditorScreen;
