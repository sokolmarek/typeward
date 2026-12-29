import { type Msg, msg, tr } from "~/i18n";
import type { TemplateManifest } from "~/ipc";

interface Texts {
  name: Msg;
  description: Msg;
  /** The labels of the variables, by key. */
  labels?: Record<string, Msg>;
}

/**
 * The texts of the shipped templates, as in their `template.json` files under
 * `src-tauri/resources/templates/`. Rust hands those over in English.
 */
export const BUILTIN_TEMPLATES: Record<string, Texts> = {
  "builtin:article": {
    name: msg("Basic article"),
    description: msg("Single-file LaTeX article with title, author, abstract, and a starter body."),
    labels: { title: msg("Title"), author: msg("Author"), abstract: msg("Abstract") },
  },
  "builtin:beamer": {
    name: msg("Beamer slides"),
    description: msg("Beamer presentation with title slide and a few example frames."),
    labels: { title: msg("Title"), author: msg("Author"), institute: msg("Institute") },
  },
  "builtin:ieee-conference": {
    name: msg("IEEE conference paper"),
    description: msg(
      "IEEE conference template (IEEEtran class, two-column). Requires the IEEEtran class in your TeX distribution.",
    ),
    labels: {
      title: msg("Paper title"),
      authors: msg("Authors (comma-separated)"),
      abstract: msg("Abstract"),
      keywords: msg("Index terms"),
    },
  },
  "builtin:latex-sample": {
    name: msg("LaTeX sample"),
    description: msg(
      "One page with a figure, an equation, a citation and a cross-reference, ready to change.",
    ),
  },
  "builtin:typst-article": {
    name: msg("Typst article"),
    description: msg(
      "Modern Typst article with title, author, and a starter body. Compiles with the built-in Typst compiler.",
    ),
    labels: { title: msg("Title"), author: msg("Author") },
  },
  "builtin:typst-sample": {
    name: msg("Typst sample"),
    description: msg(
      "One page with a figure, an equation, a citation and a cross-reference, ready to change.",
    ),
  },
};

export const TEMPLATE_TAGS: Record<string, Msg> = {
  academic: msg("academic"),
  article: msg("article"),
  basic: msg("basic"),
  conference: msg("conference"),
  presentation: msg("presentation"),
  sample: msg("sample"),
  slides: msg("slides"),
};

/** What the file says counts, also where nobody told the table of a change. */
const shown = (text: string, known: Msg | undefined): string => (known === text ? tr(known) : text);

/** The template as it is shown. The user's own ones say what the user wrote. */
export function shownTemplate(template: TemplateManifest): TemplateManifest {
  const texts = BUILTIN_TEMPLATES[template.id];
  if (!texts) return template;
  return {
    ...template,
    name: shown(template.name, texts.name),
    description: shown(template.description, texts.description),
    tags: template.tags.map((tag) => shown(tag, TEMPLATE_TAGS[tag])),
    variables: template.variables.map((variable) => ({
      ...variable,
      label: shown(variable.label, texts.labels?.[variable.key]),
    })),
  };
}
