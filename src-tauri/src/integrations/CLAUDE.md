# Integrations: network, secrets, language checks

The rules of `src-tauri/CLAUDE.md` apply too. Git has its own notes in `vcs/`.

## Network

- **Outbound HTTP goes through `http::outbound_client_builder()`**, which makes every client say what it does with a redirect: follow none, stay on named hosts, or check the allowlist again on *every* hop. Otherwise an open redirect on an allowed host becomes an SSRF primitive.
- **Loopback HTTP is not general egress.** `is_allowed_loopback_url` pins plaintext loopback to Zotero (23119) and Ollama (11434 or the configured port). Any port would be a scanner for the user's machine.
- **WebDAV has its own screened client** (`webdav.rs`), because the user names the host:
  - It resolves the name, screens every address (loopback, link-local, cloud metadata and `0.0.0.0` always blocked; private ranges only with the opt-in), and pins the connection to the address it checked. It follows only https redirects on the same host.
  - A host is accepted only if it matches a saved, confirmed account. `webdav_enroll_probe` has no account yet, so it recomputes the account id from host and username and requires a match.
  - `request_url` rejects `.`, `..` and `.typeward` segments.
  - With the private opt-in it asks for Android's `ACCESS_LOCAL_NETWORK`: Android 17 drops connections in the home network without it, and they look like a timeout.
- **PROPFIND XML is parsed in Rust with `quick-xml`** (immune to XXE), never with the webview's DOMParser.
- **OAuth endpoints are allowlisted per provider** in `oauth_begin` (today only `api.mendeley.com`). Extra parameters cannot override the PKCE fields, and the `redirect_uri` override is loopback only. The callback compares `state` before it acts on a code or an error, because any web page can request a fixed loopback URL.
- **Links that come out of a document open only through `open_external_link`** (`external_link.rs`): http, https and mailto, after a native question that shows the address. The `opener:allow-open-url` list is for the app's own fixed addresses. Never add a host to it for document links, because project text could leave in the query string.

## Secrets

- **The frontend cannot read keyring secrets.** `credentials.rs` has `credential_set`, `credential_exists` and `credential_delete`, and no read. Rust resolves a secret through `authRef`, bound to the hosts it is for.
- **Secure storage never silently mocks.** `keyring` 3.x has no Android backend and falls through to memory, where a write "succeeds" and the next read is empty. Android therefore uses `keyring-core` with `android-native-keyring-store` (ciphertext in the app's preferences, key in the Android Keystore), and `ensure_secure_storage` fails hard when it cannot be opened. The preferences stay out of backup and device transfer (`res/xml/*_rules.xml`), because the key cannot move with them.
- **A keyring record stays short.** Windows silently fails above 2560 bytes. Every secret is one key or token, there is no chunking.
- **Keyring on Linux blocks on D-Bus**, so callers wrap it in `spawn_blocking`.

## Spelling and grammar (`grammar/`, `spell/`)

- **They run in-process and are OFF by default.** With `integrations.grammar.enabled` off there is no IPC at all.
- `spell/prose` alone decides what is prose, for the Hunspell dictionaries and Harper's rules alike. Harper's own tokenizer and markup parsers know English only.
- A document whose main language has no dictionary reports it in `missing` and gets no spelling outside its English paragraphs. Flagging every word of it would be worse than nothing.
- Harper needs seconds for a long document, so `grammar_check` stops after `RULES_BUDGET` with `complete: false`, and the frontend has to ask again at once.
- **A word can take a Hunspell dictionary exponential time.** `spell/vocabulary.rs` does not judge words over 40 letters and stops looking up after 3 s of slow words in one check. Hungarian needs both.
- `spelling_hash` is what `grammar/ignored.json` stores. Computing it differently brings back every problem the user has ignored.
- The dictionaries on offer are pinned to one commit, with a size and a SHA-256 per file. They are fetched on a click only, without redirects.
