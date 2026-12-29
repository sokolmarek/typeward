import { Match, Suspense, Switch, lazy } from "solid-js";
import type { Component } from "solid-js";
import {
  cancelActiveCompile,
  compileStartedAt,
  createThreadFromPdfSelection,
  readProjectSource,
  resolveForward,
  syncInverseFromPdfClick,
} from "~/commands/actions";
import { PdfViewer } from "~/components/pdf/PdfViewer";
import { inBackground } from "~/lib/in-background";
import { createPdfAnnotations } from "~/lib/pdf-annotations/mapper";
import {
  activeFile,
  compileState,
  consumeScrollAnchor,
  downloadingPackages,
  lastResult,
  pdfScrollTarget,
  pdfVersion,
  project,
  setPdfViewportTop,
} from "~/stores/editor-store";
import { allThreads, requestThreadPanel } from "~/stores/review-store";
import { previewMode, revealCompileErrors } from "~/stores/ui-store";

// Defer the markdown preview stack (katex + markdown-it + dompurify, ~300 KB
// raw) out of the editor's critical chunk — it loads only when a .md tab is
// opened, which is occasional for LaTeX/Typst projects. Named export, hence
// the default-mapping. Lazy-loading changes load timing only, not the
// DOMPurify-sandboxed render path.
const MarkdownPreview = lazy(() =>
  import("~/components/preview/MarkdownPreview").then((m) => ({
    default: m.MarkdownPreview,
  })),
);

/**
 * Right pane: the single owner of the markdown-vs-PDF decision, shared by all
 * the layouts.
 */
export const PreviewPane: Component<{
  previewKind: "markdown" | "pdf";
  pdfPath: string | null;
  mdBaseDir: string;
  mdTheme: "dark" | "light";
  onCompile: () => void;
  /** No frame and no toolbar, see PdfViewer. */
  bare?: boolean;
}> = (props) => {
  // Show the in-app .md preview only when a markdown tab is active AND the pane
  // is in its default "pdf" mode. Console/AI (and any future pane mode) live
  // inside PdfViewer, so mount it for those even over a markdown file —
  // otherwise the compile-error -> console redirect (see the effect in
  // TextShell) would silently no-op whenever a .md tab happened to be active.
  const showMarkdown = () =>
    props.previewKind === "markdown" && previewMode() === "pdf";

  // In-PDF review/TODO highlights (E10c): open threads forward-searched to page
  // geometry, only while the PDF is actually showing.
  const annotations = createPdfAnnotations({
    enabled: () =>
      !showMarkdown() &&
      previewMode() === "pdf" &&
      !!props.pdfPath,
    threads: () => allThreads().filter((t) => t.status === "open"),
    project,
    outputPath: () => props.pdfPath,
    pdfVersion,
    getContent: (rel) => {
      const p = project();
      return p ? readProjectSource(p, rel) : Promise.resolve(null);
    },
    resolveForward,
  });

  return (
    <div
      data-pane="preview"
      class={`flex h-full flex-col overflow-hidden ${props.bare ? "" : "glass rounded-xl"}`}
    >
      <Switch>
        <Match when={showMarkdown()}>
          <Suspense fallback={null}>
            <MarkdownPreview
              content={() => activeFile()?.content ?? ""}
              baseDir={props.mdBaseDir}
              theme={() => props.mdTheme}
            />
          </Suspense>
        </Match>
        <Match when={!showMarkdown()}>
          <PdfViewer
            bare={props.bare}
            path={props.pdfPath}
            version={pdfVersion()}
            onCompile={props.onCompile}
            compiling={compileState() === "compiling"}
            onCancelCompile={() => inBackground(cancelActiveCompile())}
            compileStartedAt={compileStartedAt()}
            downloadingPackages={downloadingPackages()}
            stale={compileState() === "error" && props.pdfPath !== null}
            fromLastBuild={lastResult()?.seeded === true}
            chapterOnly={lastResult()?.chapterOnly === true}
            onShowErrors={revealCompileErrors}
            scrollTarget={pdfScrollTarget()}
            onViewportTop={(page, y) => setPdfViewportTop({ page, y })}
            consumeScrollAnchor={() => {
              const a = consumeScrollAnchor();
              return a ? { relPath: a.relPath, line: a.line } : null;
            }}
            resolveScrollAnchor={async (relPath, line) => {
              const p = project();
              const out = lastResult()?.outputPath;
              if (!p || !out) return null;
              const loc = await resolveForward(p, out, relPath, line);
              return loc ? { page: loc.page, y: loc.y } : null;
            }}
            onPageClick={(page, x, y, selectedText) => {
              inBackground(syncInverseFromPdfClick(page, x, y, selectedText));
            }}
            onCreateThread={(input) => inBackground(createThreadFromPdfSelection(input))}
            onOpenThread={(threadId) => requestThreadPanel(threadId)}
            annotations={annotations()}
          />
        </Match>
      </Switch>
    </div>
  );
};
