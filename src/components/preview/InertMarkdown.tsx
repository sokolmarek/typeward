import type { Component } from "solid-js";
import { createEffect } from "solid-js";

import { renderInertMarkdown } from "~/lib/inert-markdown";
import { recordError } from "~/lib/telemetry";

/** Formatted text from elsewhere, without links and images. Its size follows
 *  the element around it. */
export const InertMarkdown: Component<{
  content: string;
  /** Keep the line breaks of the text. */
  breaks?: boolean;
  /** For what is added to the finished text. */
  onRendered?: (host: HTMLElement) => void;
}> = (props) => {
  let host: HTMLDivElement | undefined;
  createEffect(() => {
    const { content, breaks, onRendered } = props;
    void renderInertMarkdown(content, { breaks })
      .then((html) => {
        if (!host) return;
        host.innerHTML = html;
        onRendered?.(host);
      })
      .catch((e: unknown) => {
        // The text without its formatting is better than an empty space.
        if (host) {
          host.textContent = content;
          host.classList.add("whitespace-pre-wrap");
        }
        recordError("markdown", "formatting a text failed", e);
      });
  });
  return <div ref={host} class="md-preview ai-md select-text" />;
};
