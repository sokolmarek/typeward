/** What the viewer paints over a page that is on screen: search matches and
 *  link boxes. Both sit under the text layer, so text stays selectable. */
import type { Component } from "solid-js";
import { For, Index, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { PtRect } from "~/components/pdf/annotation-rects";
import type { PageLink } from "~/components/pdf/page-links";
import type { TextMatch } from "~/components/pdf/page-text";
import type { PdfSearch } from "~/components/pdf/pdf-search";
import { t } from "~/i18n";

const box = (r: PtRect, scale: number, grow: number) => ({
  left: `${(r.left - grow) * scale}px`,
  top: `${(r.top - grow) * scale}px`,
  width: `${(r.width + 2 * grow) * scale}px`,
  height: `${(r.height + 2 * grow) * scale}px`,
});

export const SearchLayer: Component<{
  page: number;
  scale: number;
  /** The page is drawn dark, so a match has to add light instead of ink. */
  inverted: boolean;
  search: PdfSearch;
  rectsOf: (page: number, matches: readonly TextMatch[]) => Promise<PtRect[][]>;
}> = (props) => {
  const matches = createMemo(() => props.search.matchesOn(props.page));
  const [rects, setRects] = createSignal<PtRect[][]>([]);
  createEffect(
    on(matches, (m) => {
      let live = true;
      onCleanup(() => {
        live = false;
      });
      if (m.length === 0) {
        setRects([]);
        return;
      }
      void props.rectsOf(props.page, m).then(
        (r) => live && setRects(r),
        () => live && setRects([]),
      );
    }),
  );
  const currentIndex = createMemo(() => {
    const cur = props.search.current();
    return cur?.page === props.page ? cur.index : -1;
  });
  return (
    <Index each={rects()}>
      {(lines, i) => (
        <For each={lines()}>
          {(r) => (
            <div
              data-search-match={currentIndex() === i ? "current" : ""}
              class="pointer-events-none absolute rounded-[2px]"
              style={{
                ...box(r, props.scale, 1),
                "z-index": 1,
                // Multiply keeps black letters black on a white page, screen
                // keeps light letters light on a dark one.
                "mix-blend-mode": props.inverted ? "screen" : "multiply",
                background: "color-mix(in srgb, var(--color-warn) 45%, transparent)",
                outline:
                  currentIndex() === i ? "2px solid var(--color-accent-1)" : undefined,
                "outline-offset": "1px",
              }}
            />
          )}
        </For>
      )}
    </Index>
  );
};

/**
 * Focusable boxes for the links of a page. The mouse never reaches them: the
 * text layer lies on top, and the page itself decides what a click means, so
 * that a double-click on a link can still jump to the source.
 */
export const LinkLayer: Component<{
  page: number;
  scale: number;
  /** Changes when another document is open. */
  document: number;
  load: (page: number) => Promise<PageLink[]>;
  /** Reports the links for hit testing; empty when the page goes away. */
  onLinks: (page: number, links: PageLink[]) => void;
  onFocusLink: (link: PageLink | null) => void;
  onFollow: (link: PageLink) => void;
}> = (props) => {
  const [links, setLinks] = createSignal<PageLink[]>([]);
  createEffect(() => {
    void props.document;
    const { page } = props;
    let live = true;
    void props.load(page).then(
      (found) => {
        if (!live) return;
        setLinks(found);
        props.onLinks(page, found);
      },
      () => {},
    );
    onCleanup(() => {
      live = false;
      setLinks([]);
      props.onLinks(page, []);
    });
  });
  return (
    <For each={links()}>
      {(link) => (
        <button
          type="button"
          role="link"
          aria-label={
            "url" in link
              ? t("Open {url}", { url: link.url })
              : t("Go to page {page}", { page: link.at.page })
          }
          class="pointer-events-none absolute rounded-[2px]"
          style={{ ...box(link.rects[0]!, props.scale, 1), "z-index": 1 }}
          onFocus={() => props.onFocusLink(link)}
          onBlur={() => props.onFocusLink(null)}
          onClick={(e) => {
            // The page box would take the same click for a click on the page.
            e.stopPropagation();
            props.onFollow(link);
          }}
        />
      )}
    </For>
  );
};
