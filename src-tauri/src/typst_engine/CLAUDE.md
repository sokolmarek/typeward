# The built-in Typst compiler

- **It runs in a child process**, speaking JSON lines over stdin and stdout: on desktop this same executable started with `--typst-worker`, on Android a second program (`examples/typst_worker.rs`), because the app there is a library. A document can loop forever or crash the compiler, and only a separate process can be killed for that without taking the editor down.
- On desktop, `main.rs` checks for the worker argument before anything else, or the child registers as a second app instance.
- `scripts/build-android-worker.mjs` packs the Android program as `libtypst_worker.so`. Keep `useLegacyPackaging` in `build.gradle.kts`, or it never becomes a file that can be started.
- **The worker never touches the network.** It reports missing `@preview` packages, and the main process downloads them (`packages.rs`) through `outbound_client_builder`, never with `compile.strictOffline` on.
- **A document reads only its own project folder and package folders.** Keep the canonical-path check in `confined()`: Typst's own path type stops `..`, but not a junction or symlink inside a cloned project.
- **What the compiler remembers between compiles is most of its memory** (`CACHE_AGE`). Android keeps less of it, and its program has `mimalloc` as allocator, because the system's own one gives up on a document of 850 pages. Measure on a tablet before changing either.
- The `typst*` crates are pinned with `=` and upgraded together. Their API changes in every release.
