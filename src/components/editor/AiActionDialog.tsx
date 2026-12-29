import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Check, Copy, Flag, Loader2, Square } from "lucide-solid";
import type { Component } from "solid-js";
import {
  Show,
  createEffect,
  createSignal,
  on,
  onCleanup,
} from "solid-js";

import {
  requestAiAction_,
  setRequestAiAction,
  type AiActionRequestInfo,
} from "~/commands/palette-store";
import { Button } from "~/components/primitives/Button";
import { Dialog } from "~/components/primitives/Dialog";
import { mountHistoryDiff } from "~/components/editor/history-diff";
import { t } from "~/i18n";
import {
  type TextRange,
  bareReply,
  continueAfter,
  endOfLines,
  fitToSelection,
  mapRange,
} from "~/integrations/ai/apply";
import { activeProvider } from "~/integrations/ai/registry";
import { untilAborted } from "~/integrations/ai/stream";
import { describeIpcError } from "~/lib/errors";
import { APP_LINKS, openAppLink } from "~/lib/external-link";
import { inBackground } from "~/lib/in-background";
import { toLF } from "~/lib/reviews/lines";
import { notifyError, notifySuccess } from "~/lib/toast";
import { resolveSelectedModel } from "~/stores/ai-chat-store";
import { activeFile } from "~/stores/editor-store";
import { getActiveEditorView, replaceRange } from "~/stores/editor-view-store";
import { integrationsSettings } from "~/stores/settings-store";

/** How a reply ended. Only a complete one may replace the user's text. */
type Outcome = "complete" | "stopped" | "cut-off" | "failed";

/**
 * Streaming preview for the transform/continue AI editor actions. Lazy-mounted
 * at the App root (SaveTemplateDialog pattern); a request from `runAiAction`
 * opens it, streams the provider's reply, then shows a read-only unified diff
 * of selection → result (via `@codemirror/merge`, dynamic-imported through
 * `mountHistoryDiff`) with Replace / Insert / Copy apply mechanics.
 *
 * The request carries the file and its text from the moment it was made. The
 * place is looked up again when the reply is applied, so a change elsewhere in
 * the file moves it and a change of the passage itself leaves only Copy.
 */
export const AiActionDialog: Component = () => {
  const [result, setResult] = createSignal("");
  const [streaming, setStreaming] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [outcome, setOutcome] = createSignal<Outcome>("complete");

  let abortController: AbortController | null = null;
  let diffHost: HTMLDivElement | undefined;
  let unmountDiff: (() => void) | null = null;

  const request = requestAiAction_;
  const open = () => request() !== null;

  const close = () => {
    abortController?.abort();
    setRequestAiAction(null);
  };

  const destroyDiff = () => {
    unmountDiff?.();
    unmountDiff = null;
    if (diffHost) diffHost.innerHTML = "";
  };

  /** The text of the file the request was made in, while it is the open one. */
  const currentDoc = (): string | null => {
    const file = activeFile();
    if (!file || file.path !== request()?.snapshot.path) return null;
    return getActiveEditorView()?.state.doc.toString() ?? toLF(file.content);
  };

  /** Where the passage is now, or null when it is gone. */
  const target = (doc = currentDoc()): TextRange | null => {
    const req = request();
    return req && doc !== null ? mapRange(req.snapshot.doc, doc, req.snapshot) : null;
  };

  const canReplace = () => outcome() === "complete" && target() !== null;

  /** What the user has to know before applying the reply. */
  const note = (): string | null => {
    if (streaming() || !result()) return null;
    if (target() === null) {
      return t("This passage has changed since the action started. Copy the reply and put it in by hand.");
    }
    switch (outcome()) {
      case "stopped":
        return t("You stopped this reply before it was complete, so it cannot replace the selection.");
      case "cut-off":
        return request()?.kind === "transform"
          ? t(
              "The model reached its length limit and the end is missing, so this cannot replace the selection. Select a shorter passage.",
            )
          : t("The model reached its length limit, so the end is missing.");
      default:
        return null;
    }
  };

  function mountDiff(req: AiActionRequestInfo, text: string): void {
    if (req.kind !== "transform" || text.length === 0 || !diffHost) return;
    inBackground(mountHistoryDiff(diffHost, req.snapshot.text, text).then((dispose) => {
      // A newer request may have started while the merge chunk loaded.
      if (request()?.generation === req.generation) {
        unmountDiff = dispose;
      } else {
        dispose();
      }
    }));
  }

  async function stream(req: AiActionRequestInfo): Promise<void> {
    // A palette shortcut can fire over the open dialog — abort the superseded
    // stream before claiming the slot (the signal propagates to
    // ai_stream_abort), or its Rust task and provider request run to
    // completion with no consumer.
    abortController?.abort();
    abortController = null;
    destroyDiff();
    const finished = (reply: string) =>
      req.kind === "transform" ? fitToSelection(reply, req.snapshot.text) : bareReply(reply);
    setError(null);
    setOutcome("complete");
    // Chat-bubble "Apply to selection" arrives final — no request to send.
    if (req.presetResult !== undefined) {
      const text = finished(req.presetResult);
      setStreaming(false);
      setResult(text);
      mountDiff(req, text);
      return;
    }
    setResult("");
    setStreaming(true);
    const controller = new AbortController();
    abortController = controller;
    let acc = "";
    let ended: Outcome = "complete";
    try {
      const prov = activeProvider(integrationsSettings().ai.ollamaBaseUrl);
      if (!prov) {
        throw new Error(t("No AI provider active. Pick one in Settings → AI providers."));
      }
      const model = await untilAborted(resolveSelectedModel(prov), controller.signal);
      if (model === undefined) return;
      if (!model) {
        throw new Error(
          t("No model available; the provider may be unreachable. Check Settings → AI providers."),
        );
      }
      // Only model + messages — no temperature/maxTokens (the o-series
      // rejects both; provider defaults are fine).
      for await (const chunk of prov.chat(req.messages, {
        model,
        signal: controller.signal,
      })) {
        if (request()?.generation !== req.generation) return;
        if (chunk.delta) {
          acc += chunk.delta;
          setResult(acc);
        }
        if (chunk.cutOff) ended = "cut-off";
        if (chunk.done) break;
      }
    } catch (e) {
      ended = "failed";
      if (request()?.generation === req.generation) {
        setError(describeIpcError(e));
      }
    } finally {
      if (request()?.generation === req.generation) {
        const text = finished(acc);
        setOutcome(controller.signal.aborted ? "stopped" : ended);
        setResult(text);
        setStreaming(false);
        abortController = null;
        mountDiff(req, text);
      }
    }
  }

  createEffect(
    on(
      () => request()?.generation,
      (generation) => {
        if (generation === undefined) return;
        const req = request();
        if (req) inBackground(stream(req));
      },
    ),
  );

  onCleanup(() => {
    abortController?.abort();
    destroyDiff();
  });

  const applyReplace = () => {
    const at = target();
    if (!at || !canReplace() || !result()) return;
    if (replaceRange(at.from, at.to, result())) close();
  };

  const applyInsert = () => {
    const doc = currentDoc();
    const at = target(doc);
    if (doc === null || !at || !result()) return;
    const below = request()?.kind === "transform";
    const pos = below ? endOfLines(doc, at) : at.to;
    const text = below
      ? `\n${result().replace(/^\n+|\s+$/g, "")}`
      : continueAfter(doc.slice(0, pos), result(), doc.slice(pos));
    if (replaceRange(pos, pos, text)) close();
  };

  const copyResult = async () => {
    try {
      await writeText(result());
      notifySuccess(t("Copied"));
    } catch (e) {
      notifyError(t("Couldn't copy"), describeIpcError(e));
    }
  };

  return (
    <Dialog
      open={open()}
      onOpenChange={(v) => {
        if (!v) close();
      }}
      title={request()?.label ?? "AI"}
      description={
        request()?.kind === "transform"
          ? t("Review the change, then replace the selection or insert below it.")
          : t("Review the draft, then insert it at the cursor.")
      }
      widthClass="w-[640px]"
      footer={
        <>
          <Show when={streaming()}>
            <Button
              variant="danger"
              size="compact"
              class="rounded-lg font-semibold"
              onClick={() => abortController?.abort()}
              leadingIcon={<Square size={12} stroke-width={2.2} />}
            >
              {t("Stop")}
            </Button>
          </Show>
          <Show when={!streaming() && result().length > 0}>
            <Button
              size="compact"
              class="rounded-lg"
              onClick={() => inBackground(copyResult())}
              leadingIcon={<Copy size={12} />}
            >
              {t("Copy")}
            </Button>
            <Button
              size="compact"
              class="rounded-lg"
              disabled={target() === null}
              onClick={applyInsert}
            >
              {request()?.kind === "transform" ? t("Insert below") : t("Insert at cursor")}
            </Button>
            <Show when={request()?.kind === "transform"}>
              <Button
                variant="primary"
                size="compact"
                class="rounded-lg font-semibold"
                disabled={!canReplace()}
                onClick={applyReplace}
                leadingIcon={<Check size={12} stroke-width={2.2} />}
              >
                {t("Replace")}
              </Button>
            </Show>
          </Show>
        </>
      }
    >
      <div class="flex min-h-[160px] flex-col gap-3">
        <Show when={streaming()}>
          <div class="flex items-center gap-2 text-sm text-fg-3">
            <Loader2 size={13} class="animate-spin" />
            {t("Generating…")}
          </div>
          <div
            class="mono select-text whitespace-pre-wrap rounded-md p-3 text-sm leading-relaxed text-fg-1 glass-inset max-h-[300px] overflow-auto scroll"
          >
            {result() || "…"}
          </div>
        </Show>

        <Show when={!streaming() && request()?.kind === "continue" && result()}>
          <div class="mono select-text whitespace-pre-wrap rounded-md p-3 text-sm leading-relaxed text-fg-1 glass-inset max-h-[380px] overflow-auto scroll">
            {result()}
          </div>
        </Show>

        {/* The unified diff mounts here after a transform completes. */}
        <div
          ref={diffHost}
          class="glass-inset overflow-auto scroll rounded-md"
          classList={{
            hidden: streaming() || request()?.kind !== "transform" || !result(),
          }}
          style={{ "max-height": "380px" }}
        />

        <Show when={!streaming() && !result() && !error()}>
          <div class="text-sm text-fg-3">
            {outcome() === "stopped"
              ? t("Stopped before anything came back.")
              : t("Nothing came back from the provider.")}
          </div>
        </Show>

        <Show when={note()}>
          <div role="status" class="select-text text-sm text-fg-2">
            {note()}
          </div>
        </Show>

        <Show when={error()}>
          <div
            role="alert"
            class="select-text rounded-md border border-[var(--color-err)]/40 bg-[var(--color-err)]/10 px-3 py-2 text-sm text-[var(--color-err)]"
          >
            {error()}
          </div>
        </Show>

        <Show when={!streaming() && result()}>
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-fg-3">
            <span>{t("Answers are made by a model and can be wrong.")}</span>
            <Button
              variant="ghost"
              size="sm"
              title={t(
                "Report this answer. A new issue on GitHub opens in the browser; Typeward itself sends nothing.",
              )}
              leadingIcon={<Flag size={12} />}
              onClick={() => openAppLink(APP_LINKS.newIssue)}
            >
              {t("Report this answer")}
            </Button>
          </div>
        </Show>
      </div>
    </Dialog>
  );
};
