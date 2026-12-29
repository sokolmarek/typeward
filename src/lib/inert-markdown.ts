/**
 * Markdown from elsewhere (the answer of a model, a language server, the notes
 * of a release) as HTML with nothing in it that acts. The text is remote
 * content per the threat model, so it goes through DOMPurify like every other
 * HTML sink, and `<a>`/`<img>` never render: no navigation and no beacons
 * (the text of a link still shows). markdown-it and DOMPurify ride the lazy
 * "markdown" vendor chunk through dynamic imports, same as MarkdownPreview, so
 * this adds nothing to the boot path.
 */

interface Options {
  /** Keep the line breaks of the text, which Markdown takes for spaces. */
  breaks?: boolean;
}

type Render = (src: string, options: Options) => string;

let rendererPromise: Promise<Render> | null = null;

async function loadRenderer(): Promise<Render> {
  const [{ default: MarkdownIt }, { default: DOMPurify }] = await Promise.all([
    import("markdown-it"),
    import("dompurify"),
  ]);
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
  // Links render as their text only; images collapse to their alt text.
  md.renderer.rules.link_open = () => "";
  md.renderer.rules.link_close = () => "";
  md.renderer.rules.image = (tokens, idx) =>
    md.utils.escapeHtml(tokens[idx]?.content ?? "");
  return (src, { breaks = false }) =>
    DOMPurify.sanitize(md.set({ breaks }).render(src), { FORBID_TAGS: ["a", "img"] });
}

export async function renderInertMarkdown(src: string, options: Options = {}): Promise<string> {
  rendererPromise ??= loadRenderer();
  const render = await rendererPromise;
  return render(src, options);
}
