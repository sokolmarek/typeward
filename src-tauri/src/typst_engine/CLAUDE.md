# The built-in Typst compiler

- **It runs in a child process**: this same executable started with `--typst-worker`, speaking JSON lines over stdin and stdout. A document can loop forever or crash the compiler, and only a separate process can be killed for that without taking the editor down.
- `main.rs` checks for the worker argument before anything else, or the child registers as a second app instance.
- **The worker never touches the network.** It reports missing `@preview` packages, and the main process downloads them (`packages.rs`) through `outbound_client_builder`, never with `compile.strictOffline` on.
- **A document reads only its own project folder and package folders.** Keep the canonical-path check in `confined()`: Typst's own path type stops `..`, but not a junction or symlink inside a cloned project.
- The `typst*` crates are pinned with `=` and upgraded together. Their API changes in every release.
