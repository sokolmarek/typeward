import type { ChangeSpec, Extension } from "@codemirror/state";
import { hoverTooltip, type EditorView, type Tooltip } from "@codemirror/view";
import { t } from "~/i18n";
import { definitionSource, type DefinitionSource } from "~/lib/editing/definition";
import { documentFormatter, type DocumentFormatter } from "~/lib/editing/format-document";
import { notifyInfo } from "~/lib/toast";
import { requestGotoSource } from "~/stores/editor-store";
import { indexCitations, indexLabels } from "~/stores/index-store";
import type { JsonRpcClient } from "./client";
import {
  cmOffsetToLspPos,
  lspPosToOffset,
  relPathInProject,
  type LspRange,
} from "./protocol";
import { resolveRefCiteTarget } from "./ref-cite-goto";

/** What a language server knows about the text at the pointer or the cursor. */

interface FeatureOptions {
  client: JsonRpcClient;
  uri: string;
  rootUri: string;
  languageId: string;
  capabilities: Record<string, unknown>;
}

type HoverContents = string | { value: string } | HoverContents[];
type Location = { uri: string; range: LspRange };
type LocationLink = { targetUri: string; targetSelectionRange: LspRange };

/** `flush` hands the server the edits it has not seen yet. */
export function serverFeatures(opts: FeatureOptions, flush: () => void): Extension {
  const ask = <T>(method: string, params: object, timeoutMs?: number): Promise<T> => {
    flush();
    return opts.client.request<T>(
      `textDocument/${method}`,
      { textDocument: { uri: opts.uri }, ...params },
      timeoutMs,
    );
  };

  const hover = async (view: EditorView, pos: number): Promise<Tooltip | null> => {
    // The project index has its own preview for these.
    const own =
      opts.languageId === "latex" &&
      resolveRefCiteTarget(view.state.doc.toString(), pos, "", indexLabels(), indexCitations());
    if (own) return null;
    const found = await ask<{ contents: HoverContents; range?: LspRange } | null>("hover", {
      position: cmOffsetToLspPos(pos, view),
    }).catch(() => null);
    const html = found ? await hoverHtml(found.contents) : "";
    if (!found || !html) return null;
    return {
      pos: found.range ? (lspPosToOffset(found.range.start, view) ?? pos) : pos,
      end: found.range ? (lspPosToOffset(found.range.end, view) ?? pos) : pos,
      above: true,
      create: () => {
        const dom = document.createElement("div");
        dom.className = "cm-server-hover scroll md-preview ai-md select-text";
        dom.innerHTML = html;
        return { dom };
      },
    };
  };

  const definition: DefinitionSource = async (view, pos) => {
    const found = await ask<Location | (Location | LocationLink)[] | null>("definition", {
      position: cmOffsetToLspPos(pos, view),
    }).catch(() => null);
    const first = Array.isArray(found) ? found[0] : found;
    if (!first) return false;
    const [uri, range] =
      "targetUri" in first
        ? [first.targetUri, first.targetSelectionRange]
        : [first.uri, first.range];
    const relPath = relPathInProject(uri, opts.rootUri);
    if (relPath === null) {
      notifyInfo(t("Defined outside this project"), decodeURIComponent(uri.replace(/^.*\//, "")));
    } else {
      requestGotoSource(relPath, range.start.line + 1);
    }
    return true;
  };

  const format: DocumentFormatter = async (view) => {
    const edits = await ask<{ range: LspRange; newText: string }[] | null>(
      "formatting",
      { options: { tabSize: view.state.tabSize, insertSpaces: true } },
      30_000,
    );
    if (!edits) {
      return opts.uri.endsWith(".tex")
        ? t("texlab formats .tex files with latexindent, which it could not run.")
        : t("The language server had no answer for this file.");
    }
    return edits.map(
      (e): ChangeSpec => ({
        from: lspPosToOffset(e.range.start, view) ?? 0,
        to: lspPosToOffset(e.range.end, view) ?? 0,
        insert: e.newText,
      }),
    );
  };

  const offers = (provider: string): boolean => !!opts.capabilities[provider];
  return [
    offers("hoverProvider") ? hoverTooltip(hover) : [],
    offers("definitionProvider") ? definitionSource.of(definition) : [],
    offers("documentFormattingProvider") ? documentFormatter.of(format) : [],
  ];
}

async function hoverHtml(contents: HoverContents): Promise<string> {
  const text = markdownOf(contents).trim();
  if (!text) return "";
  // Documentation of a package is text from outside, so it goes through the
  // same renderer as an AI answer: sanitized, and without links or images.
  const { renderAssistantMarkdown } = await import("~/components/editor/ai-markdown");
  return renderAssistantMarkdown(text);
}

const markdownOf = (contents: HoverContents): string =>
  typeof contents === "string"
    ? contents
    : Array.isArray(contents)
      ? contents.map(markdownOf).join("\n\n")
      : contents.value;
