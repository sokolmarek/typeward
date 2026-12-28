import type { Component } from "solid-js";
import { languageSetting } from "~/i18n";
import { createEffect, on, onCleanup, onMount } from "solid-js";
import {
  adoptExistingPreview,
  closePreviewWindow,
  listenPreviewUp,
  sendPreviewScroll,
  sendPreviewState,
  type PreviewState,
  type PreviewUp,
} from "~/lib/preview-window/bridge";
import { openDocumentLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { createPdfAnnotations } from "~/lib/pdf-annotations/mapper";
import { recordError } from "~/lib/telemetry";
import {
  compileActiveProject,
  createThreadFromPdfSelection,
  readProjectSource,
  resolveForward,
  syncInverseFromPdfClick,
} from "~/commands/actions";
import {
  compileState,
  lastResult,
  pdfScrollTarget,
  pdfVersion,
  project,
} from "~/stores/editor-store";
import { allThreads, requestThreadPanel } from "~/stores/review-store";
import { previewDetached } from "~/stores/ui-store";
import { accent, theme } from "~/themes/theme-store";

/**
 * Non-visual coordinator for the detached PDF preview window (E11). Mounted
 * once in the editor shell so it stays alive across attach/detach. When
 * detached it mirrors the main window's PDF state to the preview window and
 * services the intents it sends back — the main window remains the single
 * source of truth for compile, SyncTeX, the review store, and files.
 */
export const PreviewBridge: Component = () => {
  // Its own annotation mapper, active only while detached (the in-pane
  // PreviewPane owns the attached case, and is unmounted when detached).
  const annotations = createPdfAnnotations({
    enabled: () => previewDetached() && !!lastResult()?.outputPath,
    threads: () => allThreads().filter((t) => t.status === "open"),
    project,
    outputPath: () => lastResult()?.outputPath ?? null,
    pdfVersion,
    getContent: (rel) => {
      const p = project();
      return p ? readProjectSource(p, rel) : Promise.resolve(null);
    },
    resolveForward,
  });

  const snapshot = (): PreviewState => ({
    pdfPath: lastResult()?.outputPath ?? null,
    pdfVersion: pdfVersion(),
    compiling: compileState() === "compiling",
    stale: compileState() === "error" && !!lastResult()?.outputPath,
    language: languageSetting(),
    theme: theme(),
    accent: accent(),
    annotations: annotations(),
  });

  // Re-broadcast the full state on any change while detached (idempotent — the
  // ready handshake sends it too).
  createEffect(() => {
    const state = snapshot();
    if (!previewDetached()) return;
    sendPreviewState(state);
  });

  // Forward-search targets can't reach the (unmounted) in-pane viewer while
  // detached — relay them to the preview window instead.
  createEffect(
    on(
      () => pdfScrollTarget()?.generation ?? 0,
      () => {
        const t = pdfScrollTarget();
        if (t && previewDetached()) {
          sendPreviewScroll({ page: t.page, y: t.y, generation: t.generation });
        }
      },
      { defer: true },
    ),
  );

  // Showing the logs can take the preview back into the main window. The other
  // window would stay behind with a page that no longer updates.
  createEffect(
    on(previewDetached, (detached, was) => {
      if (was && !detached) inBackground(closePreviewWindow());
    }),
  );

  const handleUp = (m: PreviewUp) => {
    switch (m.type) {
      case "ready":
        sendPreviewState(snapshot());
        break;
      case "recompile":
        inBackground(compileActiveProject());
        break;
      case "inverse":
        inBackground(syncInverseFromPdfClick(m.page, m.x, m.y, m.selectedText));
        break;
      case "openThread":
        requestThreadPanel(m.threadId);
        break;
      case "openLink":
        openDocumentLink(m.url);
        break;
      case "createThread":
        inBackground(createThreadFromPdfSelection(m.input));
        break;
    }
  };

  onMount(() => {
    // Recover if a preview window is already open (main-window reload while
    // detached), then service its intents.
    inBackground(adoptExistingPreview());
    const un = listenPreviewUp(handleUp);
    onCleanup(() => void un.then((fn) => fn()).catch((e: unknown) =>
      recordError("preview-window", "letting go of the window failed", e),
    ));
  });

  return null;
};
