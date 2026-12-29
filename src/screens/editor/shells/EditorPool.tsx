import type { EditorView } from "@codemirror/view";
import type { Component } from "solid-js";
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
} from "solid-js";
import {
  languageForFile,
  lspDocumentLanguage,
  lspLanguageForFile,
  proseSyntaxForFile,
} from "~/adapters/languages";
import { CodeMirror } from "~/components/editor/CodeMirror";
import { t } from "~/i18n";
import { asGrammarDialect } from "~/ipc";
import { buildMarks } from "~/lib/build-marks";
import { resolveProjectAsset } from "~/lib/file-url";
import { harperLinter } from "~/lib/grammar/cm6";
import { recheckSoon } from "~/lib/grammar/issues";
import { pathToFileUri } from "~/lib/lsp/protocol";
import { refCiteCompletionExtension } from "~/lib/lsp/ref-cite-completion";
import { refCiteGotoExtension } from "~/lib/lsp/ref-cite-goto";
import { refDiagnosticsExtension } from "~/lib/lsp/ref-diagnostics";
import { perfMeasure } from "~/lib/perf-marks";
import { reviewExtension, syncThreadsToView } from "~/lib/reviews/cm6";
import {
  prunePool,
  withActiveEntry,
  type PoolEntry,
} from "~/screens/editor/editor-pool";
import {
  activeFile,
  openFiles,
  project,
  updateFileContentByPath,
  type OpenFile,
} from "~/stores/editor-store";
import { findSession } from "~/stores/lsp-store";
import {
  allThreads,
  requestThreadPanel,
  updateThreadOffsets,
} from "~/stores/review-store";
import {
  editorSettings,
  integrationsSettings,
  LINE_HEIGHT_VALUES,
} from "~/stores/settings-store";
import {
  markVisualPaused,
  requestVisualPopover,
  visualEditing,
} from "~/stores/visual-store";

/**
 * The editors of the open files. Each view belongs to one file for as long as
 * it lives, and only the one of the active tab is shown.
 */
export const EditorPool: Component = () => {
  // Key the editor on more than the file path: the keyed <Show> reads sessions
  // and the grammar setting untracked, so an LSP handshake that completes after
  // CodeMirror mounts — or a grammar toggle — would otherwise never attach to
  // the open file. Folding session-readiness + grammar state into the key makes
  // the editor remount (and re-run didOpen) exactly when they change. The adopt
  // generation remounts on out-of-editor content replaces (history restore,
  // conflict resolution) — the mounted CM doc is stale by definition then.
  const editorKey = createMemo<string | null>(() => {
    const f = activeFile();
    if (!f?.path) return null;
    const lspLang = lspLanguageForFile(f.relPath);
    // The session itself, not only that there is one: a background tab must
    // not keep talking to a server that has been replaced.
    const server = lspLang ? (findSession(lspLang)?.id ?? 0) : 0;
    const grammarOn = integrationsSettings().grammar.enabled;
    const grammarLang = integrationsSettings().grammar.language ?? "";
    return `${f.path}::a${f.adoptGeneration ?? 0}::s${server}::${grammarOn ? "g1" : "g0"}::${grammarLang}`;
  });

  // --- Editor view pool -----------------------------------------------------
  // Keep several files' EditorViews mounted at once (display-toggled) so a tab
  // switch to an already-open file never rebuilds CodeMirror's height-map (the
  // ~30ms→~9ms win on a 50k-line file). The reducer logic (one live view per
  // file PATH, FIFO eviction that protects the active view, stable insertion
  // order) lives in editor-pool.ts and is unit-tested there.
  const POOL_LIMIT = 4;
  const [pool, setPool] = createSignal<PoolEntry[]>([]);

  createEffect(() => {
    const key = editorKey();
    const f = activeFile();
    if (!key || !f) return;
    setPool((prev) =>
      withActiveEntry(
        prev,
        { key, path: f.path, relPath: f.relPath, tabId: f.tabId },
        POOL_LIMIT,
      ),
    );
  });

  // Drop a view when its file's tab closes (openFiles no longer lists it).
  createEffect(() => {
    const open = new Set(openFiles().map((f) => f.path));
    setPool((prev) => prunePool(prev, open));
  });

  return (
    <Show
      when={pool().length > 0}
      fallback={
        <div class="flex h-full items-center justify-center text-sm text-fg-3">
          {t("Open a file from the sidebar.")}
        </div>
      }
    >
      <div class="relative h-full w-full">
        <For each={pool()}>
          {(entry) => {
            const lang = languageForFile(entry.relPath);
            const lspLang = lspLanguageForFile(entry.relPath);
            const lspSession = lspLang ? findSession(lspLang) : undefined;
            const extras = lspSession
              ? lspSession.document({
                  uri: pathToFileUri(entry.path),
                  languageId: lspDocumentLanguage(entry.relPath),
                }) ?? []
              : [];
            const extrasList = Array.isArray(extras) ? extras : [extras];
            // Local \ref/\cite completion from the project index. When
            // texlab owns the editor it composes the source into its own
            // override (cm6.ts); here it covers the texlab-absent case.
            if (lang === "latex" && !lspSession) {
              extrasList.push(refCiteCompletionExtension());
              // Undefined-reference + duplicate-label warnings; only when
              // texlab is absent — it ships its own.
              extrasList.push(refDiagnosticsExtension(entry.relPath));
            }
            // tinymist compiles while you type and reports the same problems.
            if (lang === "latex" || (lang === "typst" && !lspSession)) {
              extrasList.push(buildMarks(entry.relPath));
            }
            // Go-to-definition for \ref/\cite from the project index — works
            // with or without texlab, reaches labels in other chapter files.
            if (lang === "latex") {
              extrasList.push(refCiteGotoExtension(entry.relPath));
            }
            // Read once per pooled view: a grammar toggle / LSP attach mints
            // a new editorKey, so a fresh entry (with fresh extras) replaces
            // this one — computing at entry creation is correct.
            const syntax = proseSyntaxForFile(entry.relPath);
            const grammarExt = integrationsSettings().grammar.enabled && syntax
              ? [
                  harperLinter({
                    projectRoot: project()?.rootPath ?? null,
                    syntax,
                    file: entry.relPath,
                    dialect: asGrammarDialect(
                      integrationsSettings().grammar.language,
                    ),
                  }),
                ]
              : [];
            const reviewExt = reviewExtension({
              // Bound to THIS pooled view's own file — several views are
              // live, so a background debounced flush must touch only its
              // own file's threads.
              onOffsetsChanged: (updates) =>
                updateThreadOffsets(
                  entry.relPath,
                  updates.map((u) => ({
                    id: u.id,
                    fromOffset: u.from,
                    toOffset: u.to,
                    anchorText: u.anchorText,
                  })),
                ),
              onGutterClick: (threadId: string) =>
                requestThreadPanel(threadId),
            });
            const isActive = () => entry.key === editorKey();
            // This entry's OWN tab (a memo, so a keystroke in the active
            // file doesn't re-run every pooled view's review effect). It
            // keeps the last state of a tab that has closed: the view
            // outlives its tab for a moment, and an empty text then would
            // take the undo history and unsaved comment positions with it.
            const tab = createMemo<OpenFile | undefined>(
              (last) =>
                openFiles().find((of) => of.tabId === entry.tabId) ?? last,
            );
            const fileContent = createMemo(() => tab()?.content ?? "");
            const [reviewView, setReviewView] =
              createSignal<EditorView | null>(null);
            // The review store is the single source of truth for anchors;
            // the CM decorations are derived. Seed on ready and re-derive on
            // any store change so the gutter never shows a stale state.
            createEffect(() => {
              const v = reviewView();
              const threads = allThreads();
              if (!v) return;
              syncThreadsToView(v, threads, entry.relPath, fileContent());
            });
            const visualOn = () => visualEditing(entry.relPath);
            // A fast-path reveal (an already-built view shown again) fires no
            // onReady, so stamp the tab-switch measure when this entry
            // becomes active. perfMeasure dedups per mark instance.
            createEffect(
              on(
                isActive,
                (active) => {
                  const view = reviewView();
                  if (active && view) {
                    perfMeasure(
                      "tab-switch-to-editor",
                      "tab-switch",
                      entry.relPath,
                    );
                    recheckSoon(view);
                  }
                },
                { defer: true },
              ),
            );
            return (
              <div
                class="absolute inset-0"
                style={{ display: isActive() ? undefined : "none" }}
              >
                <CodeMirror
                  value={fileContent()}
                  active={isActive()}
                  onChange={(text) =>
                    updateFileContentByPath(entry.path, text)
                  }
                  language={lang}
                  fontSize={editorSettings().fontSize}
                  lineHeight={LINE_HEIGHT_VALUES[editorSettings().lineHeight]}
                  lineWrap={visualOn() || editorSettings().lineWrap}
                  lineNumbers={!visualOn() && editorSettings().lineNumbers}
                  highlightActiveLine={
                    !visualOn() && editorSettings().highlightActiveLine
                  }
                  autocomplete={editorSettings().autocomplete}
                  bracketMatching={editorSettings().bracketMatching}
                  mathPreview={editorSettings().mathPreview}
                  autoCloseBrackets={editorSettings().autoCloseBrackets}
                  tabSize={editorSettings().tabSize}
                  keybindings={editorSettings().keybindings}
                  visualMode={visualOn()}
                  onVisualPause={() => markVisualPaused(entry.relPath)}
                  onVisualPopover={requestVisualPopover}
                  visualResolveAsset={(rel) => {
                    // \includegraphics paths resolve against the project
                    // root (the compiler's working directory).
                    const root = entry.path.slice(
                      0,
                      Math.max(0, entry.path.length - entry.relPath.length),
                    );
                    return resolveProjectAsset(root, rel);
                  }}
                  lspActive={!!lspSession}
                  // A renamed file finds its undo history under the new
                  // path, which is where the closing view puts it.
                  stashKey={tab()?.path ?? entry.path}
                  onReady={(v) => {
                    setReviewView(v);
                    perfMeasure(
                      "tab-switch-to-editor",
                      "tab-switch",
                      entry.relPath,
                    );
                    perfMeasure(
                      "open-to-editor",
                      "project-open",
                      entry.relPath,
                      60_000,
                    );
                  }}
                  extraExtensions={[
                    ...extrasList,
                    ...grammarExt,
                    ...reviewExt,
                  ]}
                />
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
};
