# Docs site notes

The user documentation for Typeward: Astro Starlight, its own npm project, deployed to typeward.com from `main`. The rules in the root `CLAUDE.md` apply here too.

- **Read `STYLE.md` before writing or editing a page.** It decides page skeletons, terminology, sentence length and callouts, and ends with a checklist to run on the finished page.
- **Check every claim against the code, not against another page.** Labels, defaults, toasts and error strings must match `src/` and `src-tauri/src/` character for character. Most past errors here were pages that kept describing an older version of a feature.
- **A visible change in the app needs its page updated in the same piece of work.** Search the docs for the old label or string before you finish.
- **Say "source available", never "open source".** The license withholds the right to sell.
- **No em dashes, no contractions, no emoji.** Quoted UI strings are the only exception.
- **Document only what ships.** No "coming soon", no roadmap, no page for an unfinished feature.
- When you remove or rename a page, add a redirect in `astro.config.mjs`. The sidebar there is explicit, so a new page also needs an entry.

## Commands

Run from the repository root:

```bash
npm --prefix docs ci           # once
npm --prefix docs run check    # type check
npm --prefix docs run build    # build, search index, internal link validation
npm --prefix docs run dev      # preview at localhost:4321
```
