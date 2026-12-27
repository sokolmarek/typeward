import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  Bell,
  FileQuestion,
  Folder,
  Settings as SettingsIcon,
} from "lucide-solid";
import {
  toggleNotifications,
  unreadCount,
} from "~/stores/notifications-store";
import { HistoryMenu } from "~/components/editor/HistoryMenu";
import { LayoutMenu } from "~/components/editor/LayoutMenu";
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
import { Glass } from "~/components/glass/Glass";
import { Button } from "~/components/primitives/Button";
import { RecoveryDialog } from "~/components/editor/RecoveryDialog";
import { errorText, notifyError } from "~/components/feedback/Toaster";
import {
  dismissOrphanSnapshots,
  openProject,
  openProjectFile,
  orphanSnapshots,
  restoreSnapshots,
  tabsReady,
} from "~/lib/open-project";
import {
  activeFile,
  clearGotoSource,
  compileState,
  gotoSourceIntent,
  lastResult,
  openFiles,
  project,
} from "~/stores/editor-store";
import {
  getActiveEditorView,
  setCursorLine,
  setCursorToProblem,
  setSelectionRange,
} from "~/stores/editor-view-store";
import { isTabletViewport, logsSheetOpen } from "~/stores/viewport-store";
import { isTauriMobile } from "~/lib/platform";
import { TextShell } from "./shells/text-shell";
import { DropImport } from "~/components/editor/DropImport";
import { adapterFor, compileActiveProject, openSettings } from "~/commands/actions";
import {
  registerAdapterCommands,
  unregisterAdapterCommands,
} from "~/commands/boot";
import { registerCommand, unregisterCommand } from "~/commands/registry";
import {
  focusMode,
  requestTabAction,
  revealCompileErrors,
} from "~/stores/ui-store";
import type { EditorCommand } from "~/adapters/types";

// Tab management rides the adapter-command lifecycle: registered while this
// screen shows a project, so Mod+W can't fire on the Projects or
// Settings screens. The runs raise one-shot intents consumed by the shell's
// CenterPane, which owns the dirty-close confirm and the tab order. Ctrl is
// literal on purpose (tab cycling is Ctrl+Tab on macOS too, never ⌘Tab —
// that's the OS app switcher).
const TAB_COMMANDS: EditorCommand[] = [
  {
    id: "editor.closeTab",
    title: "Close tab",
    shortcut: "Mod+W",
    group: "File",
    scope: "editor",
    when: () => activeFile() !== null,
    run: () => requestTabAction("close"),
  },
  {
    id: "editor.nextTab",
    title: "Next tab",
    shortcut: "Ctrl+Tab",
    group: "File",
    scope: "editor",
    when: () => openFiles().length > 1,
    run: () => requestTabAction("next"),
  },
  {
    id: "editor.prevTab",
    title: "Previous tab",
    shortcut: "Ctrl+Shift+Tab",
    group: "File",
    scope: "editor",
    when: () => openFiles().length > 1,
    run: () => requestTabAction("prev"),
  },
];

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
    untrack(() => void show(path));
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
        for (const cmd of TAB_COMMANDS) registerCommand(cmd);
        onCleanup(() => {
          unregisterAdapterCommands(adapter);
          for (const cmd of TAB_COMMANDS) unregisterCommand(cmd.id);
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
  void (async () => {
    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlistenCloseTab = await listen("menu:close-tab", () => {
        if (activeFile()) {
          requestTabAction("close");
          return;
        }
        void (async () => {
          try {
            const { getCurrentWindow } = await import("@tauri-apps/api/window");
            // close(), not destroy() — onCloseRequested must get its prompt.
            await getCurrentWindow().close();
          } catch {
            /* non-Tauri context */
          }
        })();
      });
      if (closeTabDisposed) {
        unlistenCloseTab();
        unlistenCloseTab = undefined;
      }
    } catch {
      /* non-Tauri context — no native menu to listen to */
    }
  })();
  onCleanup(() => {
    closeTabDisposed = true;
    unlistenCloseTab?.();
  });

  // Taskbar / Alt-Tab / Dock legibility: a permanent "Typeward" title makes
  // every window indistinguishable. Purely cosmetic, so failures (non-Tauri
  // context) are swallowed.
  const setWindowTitle = (title: string) => {
    void (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().setTitle(title);
      } catch {
        /* title is cosmetic */
      }
    })();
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
      void (async () => {
        if (!(await openProjectFile(intent.relPath))) return;
        // By now the editor of the file is mounted and registered as active,
        // unless the user has already moved to another tab.
        if (activeFile()?.relPath !== intent.relPath) return;
        if (intent.range) setSelectionRange(intent.range.from, intent.range.to);
        else if (intent.problem) setCursorToProblem(intent.problem);
        else if (intent.line !== null) setCursorLine(intent.line);
        if (wasEditing) getActiveEditorView()?.focus();
      })();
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
      {/* Always-mounted compile live region: the top-bar pill (the visible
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
              <TextShell onSelectFile={(rel) => void openProjectFile(rel)} />
            </div>
          </div>
          <RecoveryDialog
            projectRoot={project()!.rootPath}
            open={orphanSnapshots().length > 0}
            orphans={orphanSnapshots()}
            onClose={dismissOrphanSnapshots}
            onRestore={restoreSnapshots}
          />
        </Match>
      </Switch>
    </div>
  );
};

// =================================================================
// 44px Top bar — ported from design_files/Editor.html (line 6992+)
// =================================================================

const EditorTopBar: Component<{
  onBack: () => void;
  onSettings: () => void;
}> = (props) => {
  const breadcrumb = createMemo(() => {
    const p = project();
    const f = activeFile();
    if (!p) return null;
    const rel = (f?.relPath ?? p.rootFile).replace(/\\/g, "/");
    const segs = rel.split("/");
    const file = segs.pop() ?? rel;
    return { space: p.name, sub: segs.join("/"), file };
  });

  const saveLabel = createMemo(() => {
    const f = activeFile();
    if (!f) return "–";
    return f.dirty ? "Unsaved" : "Saved";
  });

  const compileLabel = createMemo(() => {
    const s = compileState();
    if (s === "compiling") return "Compiling…";
    if (s === "ok") return "Compiled";
    if (s === "error") return "Error";
    return "Idle";
  });

  const compileDuration = createMemo(() => {
    const r = lastResult();
    // A seeded result carries no real build duration — showing "0.00s" would
    // claim a compile that never ran.
    return r && !r.seeded ? `${(r.durationMs / 1000).toFixed(2)}s` : "–";
  });

  return (
    <div
      class="glass safe-bar relative z-20 flex h-[44px] flex-shrink-0 items-center border-b border-glass-stroke px-3"
      style={{ background: "var(--color-topbar-bg)" }}
    >
      <ProjectSwitcherMenu onBack={props.onBack} />

      {/* center breadcrumb + save indicator */}
      <div class="flex flex-1 items-center justify-center gap-2.5">
        <Show when={breadcrumb()}>
          {(bc) => (
            <div class="glass-soft flex h-7 items-center gap-1.5 rounded-md px-3">
              <Folder size={12} style={{ opacity: 0.5 }} />
              <span class="text-sm text-fg-2">{bc().space}</span>
              <Show when={bc().sub}>
                <span class="text-fg-4">/</span>
                <span class="text-sm text-fg-2">{bc().sub}</span>
              </Show>
              <span class="text-fg-4">/</span>
              <span class="text-sm font-medium text-fg-1">{bc().file}</span>
            </div>
          )}
        </Show>
        <div class="flex items-center gap-1.5 text-xs text-fg-3">
          <span class="relative flex h-1.5 w-1.5">
            {/* Pulse only while unsaved — a perpetual animation keeps the
                compositor from ever reaching idle for the whole session. */}
            <span
              class={`${activeFile()?.dirty ? "pulse " : ""}absolute inset-0 rounded-full`}
              style={{ background: activeFile()?.dirty ? "var(--color-warn)" : "var(--color-ok)" }}
            />
            <span
              class="absolute inset-0 rounded-full opacity-30"
              style={{
                background: activeFile()?.dirty ? "var(--color-warn)" : "var(--color-ok)",
                transform: "scale(1.6)",
              }}
            />
          </span>
          <span>{saveLabel()}</span>
        </div>
      </div>

      {/* right cluster — collaborator avatars only (none until Phase 4) */}
      <div class="flex items-center gap-2">
        {/* The pill is a control now: error → Errors console, otherwise
            recompile. Announcements live in the always-mounted role=status
            region at the screen root (this bar unmounts in focus mode). */}
        <button
          type="button"
          onClick={() => {
            if (compileState() === "error") revealCompileErrors();
            else void compileActiveProject();
          }}
          title={
            compileState() === "error" ? "Show compile errors" : "Compile project"
          }
          class="lift glass-soft flex h-7 items-center gap-1.5 rounded-full px-2.5"
        >
          <span
            class="h-1.5 w-1.5 rounded-full"
            style={{
              background:
                compileState() === "ok"
                  ? "var(--color-ok)"
                  : compileState() === "error"
                    ? "var(--color-err)"
                    : compileState() === "compiling"
                      ? "var(--color-warn)"
                      : "var(--color-fg-4)",
            }}
          />
          <span class="text-xs text-fg-2">{compileLabel()}</span>
          <span class="mono text-xs text-fg-4">·</span>
          <span class="mono text-xs text-fg-2">{compileDuration()}</span>
        </button>
        <SyncStatusBadge />
        <HistoryMenu />
        <LayoutMenu />
        <button
          type="button"
          title="Notifications"
          data-notif-toggle
          onClick={toggleNotifications}
          class="lift relative flex h-9 w-9 items-center justify-center rounded-md hover:bg-[var(--color-control-fill)]"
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
        </button>
        <button
          type="button"
          title="Settings"
          onClick={props.onSettings}
          class="lift flex h-9 w-9 items-center justify-center rounded-md hover:bg-[var(--color-control-fill)]"
        >
          <SettingsIcon class="ui-icon-chrome" style={{ opacity: 0.85 }} />
        </button>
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
