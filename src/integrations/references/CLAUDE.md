# Reference integrations

Loads when you work under `src/integrations/references/`. Covers the Zotero (local and Web) and Mendeley providers, the References panel, and the aggregated `library.bib`.

## Two rules everything else serves

- **An inserted `\cite{key}` must resolve in `library.bib`.** Search and browse therefore read BibTeX exports and insert the citekeys found there, never a provider's own item id. Inserting Mendeley `doc.id` or a Zotero item key produced citations that never matched.
- **Browsing never narrows `library.bib`.** The aggregate always carries every provider's full catalog (`refresh()` through `exportAllAsBibTex`). The panel's selection only decides what is listed.

## DOI and arXiv lookups

- **An entry from a DOI lookup is rewritten before it is saved, because Typst fails on it otherwise.** DataCite (arXiv, Zenodo) uses a URL as the key, Crossref writes the months June, July and Sept as bare words, and Crossref keys repeat for one author and year. `lookup.ts`, `bibtex.ts` and `appendLocalAddition` fix one each; compare papers by DOI, never by key alone.
- **Only a missing `library.bib` or `local.bib` counts as empty.** Any other read error must stop the write, or a locked file loses its entries.

## Zotero

- **Better BibTeX is optional.** The local provider tries BBT first (`localhost:23119/better-bibtex/...`), then Zotero 7's built-in API (`127.0.0.1:23119/api/users/0/items?format=bibtex`, paginated by the `Total-Results` header). Plain Zotero 7 with "Allow other applications" on is enough, so never make a BBT endpoint a hard requirement.
- **There is no library-id setting.** The provider discovers the personal library plus every group through `/api/users/0/groups`. `betterBibTex` settings are just `{ enabled }`, and a stale `libraryId` in an old `settings.json` is ignored on read.
- **Groups always export through the local API**, because BBT's internal library ids do not match the public group ids. The personal library exports through BBT when it is up (`library?/1/library.bib`).
- **A collection must export the same way as its library**, or its keys stop matching `library.bib`. Personal collections use BBT's pull (`/better-bibtex/collection?/1/<collKey>.bibtex`) when BBT is up; groups, and everything without BBT, use `/collections/<collKey>/items/top?format=bibtex`. Mirror the choice `exportLibrary` makes. The Web provider has no BBT and uses the web API throughout.
- **Any HTTP answer means Zotero is running.** `probeZoteroServer()` GETs `/better-bibtex/`, and only a transport failure means unreachable. An earlier HEAD probe that accepted 200 and 404 reported a live Zotero as down, since the server rejects methods an endpoint does not declare.
- **`probeBetterBibTexPlugin()` only picks the citation-key hint.** The exports try BBT and fall back on their own, so a wrong answer there costs a sentence, never a key. `Libraries.serverUp` is named for what it holds; the `tryBbt` parameters take it.
- **Trashed collections are pruned client-side.** `/collections` returns trashed collections (`deleted:true`) and their descendants and has no `includeTrashed` filter, unlike `/items`. `pruneTrashedCollections` (`zotero/nodes.ts`) drops the whole subtree and is cycle-safe.

## Mendeley

- **Pagination is an opaque cursor.** Follow the `Link: rel="next"` URL verbatim (`parseNextLink`). There is no `offset` or `start` parameter, and `limit` is at most 500.
- **`/documents` has no `folder_id` filter.** A folder's contents come from `GET /folders/{id}/documents`, which returns ids only, so per-folder BibTeX means listing ids and then fetching each `GET /documents/{id}?view=bib` with bounded concurrency and a cap of 500.
- **Exports stay sequential** because of the cursor. Zotero fetches the first page and then the rest concurrently (`mapLimit`, cap 5).

## Library nodes

- Providers may implement `listLibraryNodes()` (top-level libraries, fast) and `listCollections(libraryNodeId)` (that library's folders, lazy). Both return `LibraryNode` (`{id, name, parentId?, kind}`), and a top-level collection has no `parentId`. A provider without them falls back to one node whose `id` equals its `displayName`.
- **Build node ids with the helpers in `zotero/nodes.ts`** (`libNodeId`, `collNodeId`, `resolveNode`). The grammar is `user | group/<gid> | <lib>/c/<collKey>`. `isValidKey` accepts `[A-Za-z0-9_-]{1,64}`: wide enough for Mendeley's UUID folder ids, and still closed to `/`, `.` and whitespace.
- **The Web provider prefixes its ids with `zw:`**, so they never collide with the local provider's when both are configured.
- **`searchLibrary(query, nodeId?)` returns `[]` for an id it does not own.** It filters in-process over a cached export tagged by the stable `libId`, never by display name, which is not unique.

## Caching

- **`listCollections` is deliberately not cached.** It costs one cheap request, and a cached tree kept showing folders deleted in Zotero.
- Entry, library and node caches live for 60 seconds. Browsing exports only the selected library (`libEntriesCache`) or collection (`collCache`), not the whole catalog.
- **A Re-check in Settings must clear both downstream caches**: the provider's (`invalidate()`) and the session-cached `readyProviders` probe (`refreshAvailability()`). Without both, the badge flips to Ready while the References panel and the **Refs** tab stay empty.

## References panel

- **Exactly two selectors**: the reference manager, and one combined tree of libraries, folders and subfolders. A three-selector split was tried and rejected.
- **Query only the selected provider.** Fanning out `listLibraryNodes` or `searchLibrary` across all of them made opening slow, most of all with the networked ones.
- **Libraries render at once and folders merge in as they arrive.** Discovering every collection first was what made the panel slow to open.
- **The manager selector's presence depends on the registered count** (`providers().length > 1`, synchronous), so it appears together with the tree. Availability is asynchronous and only filters its options and drives auto-select. Validate a selection against the registered list, or it flickers.
- **Auto-select waits when a persisted selection exists**, because that selection may be a folder that cannot be validated until collections load.
- The last choice persists in two localStorage maps: `typeward.refs-provider` (`[root]` to provider id) and `typeward.refs-library` (`[root::providerId]` to node id).
