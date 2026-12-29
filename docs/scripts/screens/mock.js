// Browser-side Tauri IPC mock for capturing Typeward app screenshots.
//
// Injected with page.addInitScript(installMock, data) BEFORE the app loads.
// It fakes window.__TAURI_INTERNALS__ (and __TAURI_EVENT_PLUGIN_INTERNALS__,
// which every unlisten() touches synchronously), so the real frontend runs
// against canned data. The commands and their shapes follow src/ipc/index.ts;
// an unknown command resolves to null and is listed at the end of the run.
//
// The function must stay self-contained: Playwright serializes it, so no
// closures over module scope.

export function installMock(data) {
  const files = new Map(Object.entries(data.files));
  const callbacks = new Map();
  const listeners = new Map();
  let nextCallbackId = 1;
  let nextEventId = 1;

  // The clock starts at data.now and then runs as usual.
  const RealDate = Date;
  const shift = data.now - RealDate.now();
  window.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + shift);
      else super(...args);
    }
    static now() {
      return RealDate.now() + shift;
    }
  };

  // Set before boot-theme.js reads it, so the splash has the right colors.
  localStorage.setItem('typeward.theme', JSON.stringify({ theme: data.settings.theme, accent: data.settings.accent }));

  const textOf = (root, relPath) => files.get(root + '::' + relPath);
  const emit = (event, payload) => {
    for (const [id, l] of listeners) {
      if (l.event === event) callbacks.get(l.handler)?.({ event, id, payload });
    }
  };

  const b64ToBuf = (b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  };

  let watched = null;
  const pdfs = new Map();
  const compile = async (a) => {
    const { rootPath, rootFile } = a.project;
    const pdf = rootFile.replace(/\.tex$/, '.pdf');
    const source = textOf(rootPath, rootFile);
    await new Promise((resolve) => setTimeout(resolve, data.compileMs));
    pdfs.set(rootPath + '\\' + pdf, source.includes(data.editedMark) ? data.editedPdf : data.pdf);
    const dir = data.dirs[rootPath];
    if (!dir.some((e) => e.name === pdf)) {
      dir.push({ name: pdf, isDirectory: false, isFile: true, isSymlink: false });
      emit('watcher:' + watched + ':event', { kind: 'create', paths: [rootPath + '\\' + pdf] });
    }
    return {
      ok: true,
      outputPath: rootPath + '\\' + pdf,
      diagnostics: [],
      log: data.compileLog,
      durationMs: data.compileMs,
    };
  };

  const handlers = {
    // --- boot ---
    load_settings: () => data.settings,
    save_settings: () => null,
    set_menu_shortcuts: () => null,
    custom_themes_list: () => ({ themes: [], warnings: [] }),
    snippets_load: () => ({ snippets: [], problems: [] }),
    list_projects: () => data.projects,
    detect_tex: () => data.engineProbe,
    take_pending_open: () => null,
    updater_install_kind: () => 'nsis',

    // --- projects / editor ---
    open_project: (a) => data.projects.find((p) => p.rootPath === a.path) ?? data.projects[0],
    touch_project_opened: () => null,
    list_orphan_snapshots: () => [],
    list_review_shards: () => [],
    index_project: (a) => ({
      labels: [],
      citations: a.projectRoot === data.projects[0].rootPath ? data.citations : [],
      truncated: false,
    }),
    unindex_project: () => null,
    probe_last_build_output: () => null,
    scan_project_todos: () => [],
    watch_project: (a) => {
      watched = a.args.projectId;
      return null;
    },
    unwatch_project: () => null,
    read_project_text_file: (a) =>
      textOf(a.projectRoot, a.relPath) ?? Promise.reject('failed to read file: no such file (os error 2)'),
    write_project_text_file: (a) => {
      files.set(a.projectRoot + '::' + a.relPath, a.content);
      return null;
    },
    set_interface_language: () => null,
    write_snapshot: () => null,
    clear_snapshot: () => null,
    history_record: () => false,
    history_list_project: () => ({ versions: data.history.map(({ text, ...v }) => v), setAside: null }),
    history_read_version: (a) => data.history.find((v) => v.hash === a.hash).text,
    trust_get: () => null,
    list_project_latexmkrc: () => [],
    synctex_forward: () => null,
    synctex_inverse: () => null,
    spell_dictionaries: () => [],

    // The folder is not a repository.
    git_status: () => Promise.reject('repository at ' + data.projects[0].rootPath + ' could not be opened'),

    templates_list: () => data.templates,

    compile_latex: compile,

    // The editor runs without a language server when it cannot start one.
    start_lsp: () => Promise.reject('texlab executable not found on PATH'),

    // --- plugins ---
    'plugin:event|listen': (a) => {
      const id = nextEventId++;
      listeners.set(id, a);
      return id;
    },
    'plugin:event|unlisten': (a) => {
      listeners.delete(a.eventId);
      return null;
    },
    'plugin:event|emit': () => null,
    'plugin:event|emit_to': () => null,
    'plugin:fs|read_dir': (a) => data.dirs[a.path] ?? [],
    'plugin:fs|exists': () => false,
    'plugin:fs|read_file': (a) => {
      const pdf = pdfs.get(a.path);
      return pdf ? b64ToBuf(pdf) : Promise.reject('no such file (os error 2)');
    },
    'plugin:window|set_title': () => null,
    'plugin:window|get_all_windows': () => ['main'],
  };

  window.__TAURI_INTERNALS__ = {
    invoke(cmd, args, _options) {
      const h = handlers[cmd];
      if (!h) {
        console.warn('[mock] unhandled command:', cmd, JSON.stringify(args));
        return Promise.resolve(null);
      }
      try {
        return Promise.resolve(h(args ?? {}));
      } catch (e) {
        return Promise.reject(e);
      }
    },
    transformCallback(cb, _once) {
      const id = nextCallbackId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    convertFileSrc(path, protocol = 'asset') {
      return 'http://asset.localhost/' + encodeURIComponent(path);
    },
    metadata: {
      platform: 'windows',
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
  };

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener() {},
  };
}
