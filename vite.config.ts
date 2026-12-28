/// <reference types="vitest/config" />
import { defaultClientConditions, defineConfig } from "vite";
import solid from "vite-plugin-solid";
import tailwindcss from "@tailwindcss/vite";
import { cpSync, createReadStream, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { ASSET_DIR, missingFiles } from "./scripts/fetch-texlive.lib.mjs";

const host = process.env.TAURI_DEV_HOST;

// Build-time updater gate. Reading the checked-in pubkey here lets
// src/lib/updater.ts skip importing the plugin entirely when no key is
// configured, so a fork that strips the pubkey gets no boot cost and no runtime
// error rather than a broken update path. The CI --config overlay only flips
// `createUpdaterArtifacts`, never the pubkey, so this read is the truth.
function updaterConfigured(): boolean {
  try {
    const conf = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("./src-tauri/tauri.conf.json", import.meta.url)),
        "utf8",
      ),
    );
    return Boolean(conf?.plugins?.updater?.pubkey);
  } catch {
    return false;
  }
}

// The one version source is package.json (scripts/bump-version.mjs keeps the
// other manifests in step) — inject it so UI copy never hardcodes a literal.
function appVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8"),
    );
    return String(pkg?.version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
}

// KaTeX ships woff2 + woff + ttf for all 20 math faces; every Tauri webview
// target (WebKitGTK / WKWebView / WebView2 / Android WebView) supports woff2,
// so the woff/ttf fallbacks (~876 KB) are dead weight. Strip them from the
// stylesheet before Vite resolves url()s, so those files are never emitted.
function katexWoff2Only() {
  return {
    name: "katex-woff2-only",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (!id.replace(/\\/g, "/").includes("katex/dist/katex.min.css")) {
        return null;
      }
      const stripped = code.replace(
        /,url\([^)]+\)\s*format\("(?:woff|truetype)"\)/g,
        "",
      );
      return stripped === code ? null : { code: stripped, map: null };
    },
  };
}

// @replit/codemirror-emacs marks the two calls that fill its key and command
// tables as free of side effects, so the bundler drops them and the mode binds
// nothing. Only those two marks go. scripts/check-bundle-shape.mjs looks for
// the tables in the build.
function keepEmacsKeys() {
  return {
    name: "keep-emacs-keys",
    transform(code: string, id: string) {
      if (!id.replace(/\\/g, "/").includes("/@replit/codemirror-emacs/")) return null;
      const kept = code.replace(
        /\/\*\s*@__PURE__\s*\*\/(?=\s*EmacsHandler\.(?:bindKey|addCommands)\()/g,
        "",
      );
      return kept === code ? null : { code: kept, map: null };
    },
  };
}

// The LaTeX engines ship with the tablet apps only, and are served from the
// app's own origin because the CSP lets a worker load code from nowhere else.
// They stay out of public/, which Vite would copy into the desktop apps too.
function tabletLatex() {
  if (!["android", "ios"].includes(process.env.TAURI_ENV_PLATFORM ?? "")) return null;
  const missing = missingFiles();
  if (missing.length > 0) {
    throw new Error(
      `The LaTeX engine files for tablets are missing or outdated: ${missing.join(", ")}. Run "npm run fetch:texlive" and build again.`,
    );
  }
  return {
    name: "tablet-latex",
    writeBundle(options: { dir?: string }) {
      cpSync(ASSET_DIR, join(options.dir ?? "dist", "texlive-wasm"), { recursive: true });
    },
    configureServer(server: import("vite").ViteDevServer) {
      server.middlewares.use("/texlive-wasm", (req, res, next) => {
        const file = join(ASSET_DIR, new URL(req.url ?? "/", "http://localhost").pathname);
        if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return next();
        const type = file.endsWith(".js") ? "text/javascript" : "application/octet-stream";
        res.setHeader("Content-Type", type);
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  // hot:false under Vitest — solid-refresh's virtual module ("/@solid-refresh")
  // can't be loaded by the vitest module runner and kills .tsx test suites.
  plugins: [
    solid({ hot: !process.env.VITEST }),
    tailwindcss(),
    katexWoff2Only(),
    keepEmacsKeys(),
    tabletLatex(),
  ],
  resolve: {
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
    // Force Solid's development runtime when running under Vitest. Without dev
    // conditions, signal subscribers get tree-shaken and effects don't re-run
    // in jsdom. Vite 6 REPLACES the default conditions instead of appending,
    // so splice "development" into the defaults rather than dropping `module`
    // etc. Production builds skip this branch entirely.
    conditions: process.env.VITEST
      ? [
          ...defaultClientConditions.filter((c) => c !== "development|production"),
          "development",
        ]
      : undefined,
  },

  // Tauri expects a fixed port; fail if it's not available
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Tauri/Cargo files are watched by Tauri, not Vite
      ignored: ["**/src-tauri/**"],
    },
  },

  // texlive-wasm spawns its Web Worker via new URL("assets/worker-*.js",
  // import.meta.url). Dev prebundling would relocate the module into
  // .vite/deps and break that relative resolution — serve it as-is instead.
  optimizeDeps: {
    // Left unset, the dep scanner globs every HTML file under the project root,
    // which drags in the gitignored rival apps under bench/third-party/. Their
    // relative <script src> paths don't resolve here, and one unresolved import
    // aborts the whole pre-bundle pass (deps then trickle in lazily, with a
    // reload each). The app has exactly one entry; crawl from it.
    entries: ["index.html"],
    exclude: ["@typeward/texlive-wasm"],
  },

  // Env vars prefixed with VITE_ are exposed to the client; TAURI_ENV_* come from Tauri
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  define: {
    __UPDATER_CONFIGURED__: JSON.stringify(updaterConfigured()),
    __APP_VERSION__: JSON.stringify(appVersion()),
  },
  build: {
    target:
      process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    // `true` uses Vite 8's default Oxc minifier. The old "esbuild" minifier is
    // deprecated under Rolldown-Vite and mishandled __VITE_PRELOAD__ markers.
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    // The codemirror vendor chunk is a deliberately-split, long-cached vendor
    // bundle (~240 KB gzip); it legitimately exceeds the 500 KB raw default.
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        // The editor screen otherwise collapses CodeMirror + PDF.js + the
        // markdown stack into one ~1.5 MB chunk. Splitting the heavy vendors
        // into their own cacheable chunks lets the webview parse them in
        // parallel and keeps an editor-code edit from busting the vendor cache.
        // (katex/markdown-it only load via the lazy MarkdownPreview import, so
        // that group just gives the async chunk a stable name.)
        // @replit/codemirror-vim is intentionally NOT grouped here — it's
        // dynamically imported and must stay in its own async chunk so the
        // default vim-off config never loads it.
        advancedChunks: {
          groups: [
            {
              // Rolldown hoists shared runtime helpers (Vite's preload helper,
              // transform helpers) into whichever group first captures them —
              // landing them in a vendor chunk makes the ENTRY statically
              // import that whole vendor bundle at boot (this happened with
              // pdfjs: ~465 KB parsed pre-paint for ~1 KB of helper code).
              // Capture them first into a tiny always-loaded chunk instead.
              name: "runtime-helpers",
              // Ids are NUL-prefixed virtual modules: "\0vite/preload-helper.js",
              // "\0@oxc-project+runtime@x.y.z/helpers/esm/defineProperty.js", …
              test: /^\0(?:vite\/|@oxc-project\+runtime@)/,
            },
            {
              name: "codemirror",
              test: /[\\/]node_modules[\\/](@codemirror|@lezer)[\\/]/,
            },
            { name: "pdfjs", test: /[\\/]node_modules[\\/]pdfjs-dist[\\/]/ },
            {
              name: "markdown",
              test: /[\\/]node_modules[\\/](katex|markdown-it|markdown-it-anchor|dompurify|entities|linkify-it|mdurl|uc\.micro|punycode\.js)[\\/]/,
            },
          ],
        },
      },
    },
  },

  test: {
    environment: "jsdom",
    // jsdom's default `about:blank` is an opaque origin, where Storage is
    // unavailable; a concrete URL makes window.localStorage work so the setup
    // file below can bridge it over Node 22+'s shadowing native global.
    environmentOptions: { jsdom: { url: "http://localhost" } },
    setupFiles: ["./src/test-setup.ts"],
    globals: true,
    server: {
      deps: { inline: [/solid-js/, /@solidjs\/router/] },
    },
    alias: {
      "solid-js/web": "solid-js/web/dist/dev.js",
      "solid-js/store": "solid-js/store/dist/dev.js",
      "solid-js": "solid-js/dist/dev.js",
    },
  },
});
