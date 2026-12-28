---
title: PDF preview
description: The preview toolbar, search in the PDF, links and the outline, zoom, the ribbons, SyncTeX jumps, and the detached preview window.
---

The preview pane shows the compiled PDF with a real text layer, so you can select and copy text straight off the page. The **Layout** button in the top bar sets where the pane lives. **Split view**, the default, keeps it beside the source pane, **PDF only** hides the source pane, and **Detached preview** moves it into a window of its own. Opening a Markdown file swaps the pane to the [Markdown preview](/preview/markdown-preview/) for as long as that tab is active.

![Screenshot of the preview pane showing a compiled page and the toolbar controls this page names.](../../../assets/screens/app/pdf-pane.png)

## Known limitations

- Search in the PDF finds text, so it cannot read words inside a picture or a scanned page. It also searches page by page, and a phrase that continues on the next page is not a match.
- Typeward has no print command, neither in the preview toolbar nor in the menu bar. Select **Export → Export PDF** in the preview toolbar, then print from your PDF reader. See [Exporting your work](/projects/exports/).

## Preview toolbar

The toolbar runs left to right:

- The primary compile button, with an elapsed-time ticker beside it while a build runs.
- A caret that opens the **Compile options** popover.
- The **Export** menu. See [Exporting your work](/projects/exports/).
- A **Logs** toggle, present only while the logs panel sits **In preview panel**. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).
- An **AI** toggle, which swaps the pane to the assistant chat and carries a dot while a reply streams in. The assistant is off until you turn it on, and the toggle is absent until then. See [AI assistant](/ai/overview/).
- The PDF filename.
- **Back to where you were**, present after a jump inside the document.
- **PDF outline**, present when the PDF has bookmarks.
- **Find in PDF**.
- Page navigation, and then the **Zoom** dropdown.

In a narrow pane, the controls you need least move into a **More** menu at the end of the toolbar. The compile button, **Export**, search, the page number, and zoom always stay in the toolbar.

The **PDF** group of the command palette turns pages, zooms, and opens the search and the outline as well. To give one of those commands a shortcut, find it under **Settings → Keyboard**.

## Compile button

The button reads **Compile** until a PDF exists and **Recompile** afterwards. While a build runs it turns into a red **Stop** button. Selecting **Stop** kills the build, and the pane returns to idle with a **Compile stopped** notice rather than an error.

`Ctrl+Enter` (`Cmd+Enter` on macOS) compiles from the keyboard, and `Ctrl+S` (`Cmd+S` on macOS) saves every file with unsaved changes and then compiles once. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

## Compile options

The caret opens a popover with **Compile after autosave** and **Stop on first error** switches, which edit the global settings.

The status bar names the engine that a project compiles with, and selecting the name changes it for that project. See [Per-project build configuration](/compiling/build-configuration/).

## Page navigation

Chevrons step to the previous and next page. The current-page box is editable: type a page number and press Enter, or move the focus out of the box, to jump there. Typeward clamps out-of-range values to the document.

## Find text in the PDF

1. Select a page in the preview, and press `Ctrl+F` (`Cmd+F` on macOS). The **Find in PDF** button in the toolbar does the same from anywhere.
2. Type the text. Typeward searches the whole document, marks every match, and scrolls to the first one on the page you are reading or after it.
3. Press `Enter` for the next match and `Shift+Enter` for the previous one. `F3` and `Shift+F3` do the same while the focus is on the pages, and so do `Ctrl+G` and `Ctrl+Shift+G` (`Cmd+G` and `Cmd+Shift+G` on macOS).
4. Press `Escape` to close the search and return to the pages.

The counter shows your position, such as `3 of 27`, with a plus sign while the search is still reading a long document. When you select a few words on a page first, the search starts with them.

Search ignores case and accents, so `cafe` finds "Café". Select **Match case** to tell capitals apart. A word that is hyphenated at the end of a line still matches. The search stays open across a recompile and looks through the new pages.

`Ctrl+F` acts on the pane that has the focus. In the source pane, it opens the search panel of the file. See [Search, replace, and navigation](/editor/search-and-navigation/).

## Links and the outline

Hover over a link to see where it leads, in the lower corner of the pane.

| Link | What selecting it does |
| --- | --- |
| A place in the document, such as a citation, a cross-reference, or a contents entry | Scrolls the preview to that place |
| A web address or an email address | Asks first, showing the full address, then opens your browser or email program |
| Anything else, such as a file on your computer | Nothing. Typeward never opens it |

Links to other places in the document need a package that writes them. In LaTeX, that is `hyperref`. Typst writes them for references and for the contents list.

After a jump, select **Back to where you were** or press `Alt+Left` (`Option+Left` on macOS) to return. Typeward remembers up to 50 places until you open another document. Double-clicking a link still jumps to its source.

Select **PDF outline** to list the bookmarks of the document. The entry you are reading is marked. Move with the arrow keys, press `Enter` to go to an entry, and press `Escape` to close the list. In a narrow pane, the list lies over the pages and closes after you choose an entry.

## Zoom

Three controls set the zoom level.

| Control | What it does |
| --- | --- |
| The **Zoom** dropdown | Offers **Fit width** and **Fit page**, then the presets 50, 75, 100, 125, 150, and 200% |
| `Ctrl` and the mouse wheel (`Cmd` and the wheel on macOS), or a pinch on a trackpad or a touch screen | Zooms between 25 and 400% around the pointer or your fingers |
| **Settings → Compile & preview** | The **Default zoom** row sets the zoom for a project you have not zoomed yet: **Fit width** (the default), **Fit page**, or 80, 90, 100, 125, or 150% |

Typeward recomputes **Fit width** and **Fit page** whenever you resize the pane. It remembers the zoom of each project on this computer and uses it the next time you open the project.

## Ribbons and the empty pane

When you open a project, Typeward looks for the PDF a previous build left on disk and seeds the preview from it. You therefore start with pages instead of an empty pane, and a ribbon says where those pages came from.

| Situation | What the pane shows |
| --- | --- |
| A previous build left a PDF on disk | Those pages, under an accent-tinted **From last build. Nothing compiled yet this session** ribbon |
| A compile failed while an earlier PDF was on screen | The earlier pages, under a warning-tinted **Preview is stale. Showing the last successful compile** ribbon with a **View errors** link into the logs panel |
| No build has produced a PDF | A **Compile to render PDF** button instead of pages. While a first compile downloads packages, the pane also says that this can take a minute or two |

A preview restored from disk carries no build duration, and the **Errors** tab reads **Showing the last build**, adding that compiling refreshes the preview and surfaces diagnostics.

## Rendered pages

Pages render as you scroll them into view, and each one carries a `p. 3` margin label. A footer marks the end of the preview with the total page count.

**Settings → Compile & preview** also holds **Invert on dark themes**, off by default, which flips the white page to dark for night reading. It takes effect only while a dark theme is active, and under a light theme the pages render normally. Highlights and search marks keep their own colors.

## Comments and TODOs

Select text on a page and a floating chip offers **Comment** and **TODO**. Choosing one opens a compose card where you write the note and select **Add comment** or **Add TODO**.

Typeward paints open threads onto the pages as soft highlight bands, accent-tinted for comments and warning-tinted for TODOs, and re-places them after every recompile. A band covers the commented words when they are found on the page, and the whole typeset line when they are not. Select a band to open its thread. See [Review comments and TODOs](/editor/review-comments/).

## Forward and inverse search

- `Ctrl+J` (`Cmd+J` on macOS) scrolls the preview to the output of the line under your cursor and pulses a brief highlight. That direction is forward search.
- Double-click a PDF page, or `Shift`+click, to jump the source pane to the matching file and line. Double-clicking a word also selects that word in the source pane. That direction is inverse search.

In a LaTeX project, both directions use the SyncTeX data that a compile writes. They work with every engine, and they do nothing when **SyncTeX** is off in the build menu. See [Compiling LaTeX and reading errors](/compiling/compiling-latex/).

In a Typst project, both directions work after a compile with the built-in compiler. They do nothing when an installed `typst` made the PDF.

## Scroll position across recompiles

A successful compile swaps the new PDF in without disturbing you. Rendering is double-buffered, so the old pages stay visible until the new ones are drawn and no white flash appears, and your zoom level carries over. A recompile that leaves the PDF untouched on disk (latexmk deciding nothing changed) skips the reload entirely.

Typeward restores your scroll position in two steps. When the compile starts, it inverse-searches the top of the current viewport against the PDF still on screen and records the source file and line you were reading. Once the new PDF loads, the raw scroll offset goes back first. Typeward then refines the view so that same source line sits near the top of the viewport. Your reading position therefore survives an edit that adds or removes pages earlier in the document.

That refinement needs the same position data as the jumps. Where none is available, such as after a compile with **SyncTeX** off, the raw scroll offset restore is the silent fallback. The position can then drift when the page count changes.

## Detached preview window

The **Layout** button in the top bar (a grid icon) offers **Pane layout → Detached preview**. It opens the PDF in its own window and collapses the in-app pane, so the source pane takes the full width. That helps on a second monitor.

The detached window is PDF-only, with no **Export** menu, no **Logs** or **AI** toggles, and no **Stop** button. It keeps **Recompile**, search, links, the outline, page navigation, zoom, double-click inverse search, forward-search targets, and the review and TODO highlight bands with their selection chip. To stop a build, select **Stop compiling** in the top bar of the main window. Every action relays back to the main window, which stays the single source of truth. The detached window also follows the main window's theme and accent.

To return to the split view, select the floating **Reattach** pill or close the window. Choosing any in-pane layout from the **Layout** menu while detached closes the window too. In a window narrower than 1024 pixels, the **Layout** menu has no **Pane layout** section. Run **Detach preview** from the command palette there, and select **Reattach preview** in the menu to return.

## See also

- [Editor overview](/editor/overview/)
- [Compiling LaTeX and reading errors](/compiling/compiling-latex/)
- [Per-project build configuration](/compiling/build-configuration/)
- [Markdown preview](/preview/markdown-preview/)
- [Exporting your work](/projects/exports/)
