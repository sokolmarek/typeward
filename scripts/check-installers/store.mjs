// The package for the Microsoft Store: signed for this one machine, installed the
// way the Store installs it, used, and removed again. Most of it looks for what
// can only go wrong in a package, where Windows keeps the data of the app in a
// folder of its own, which the programs that the app starts do not see.
//
//   node store.mjs --package <.msixbundle> --shots <folder>
//                  [--tex <folder with latexmk>] [--texlab <folder>]
//                  [--installer <setup.exe>] [--no-latex]
//
// --tex and --texlab are added to the PATH half-way, after the part that needs a
// machine without LaTeX. --installer is the ordinary one, for a machine that has
// both copies.
//
// It trusts a certificate, installs packages and deletes the data of the app, so
// it runs on throwaway machines only.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sdkTool } from "../build-msix.lib.mjs";
import {
  compile,
  createProject,
  finishFirstRun,
  folderOf,
  goToLibrary,
  openProject,
  pdfTrouble,
  press,
  save,
  says,
  textOf,
  typeAfter,
  waitForEditor,
} from "./app.mjs";
import { cdpPage } from "./cdp-page.mjs";
import { Checks, arg, flag, hashTree, listTree, required, run, sleep, until } from "./lib.mjs";
import { changeSettings, settingsInUse } from "./seed.mjs";
import { enlargeScreen, json, onlyOnThrowawayMachines, openDebugger, powershell, running, runs, shootWindow, stopApp } from "./windows-lib.mjs";

onlyOnThrowawayMachines();

const PACKAGE = resolve(required("package"));
const TEX = arg("tex");
const TEXLAB = arg("texlab");
const INSTALLER = arg("installer");
const NO_LATEX = flag("no-latex");
const PORT = 9340;
const checks = new Checks(`Store package on Windows ${process.arch}`, resolve(arg("shots", "shots")));
const shoot = (name) => shootWindow(join(checks.shots, `store-${name}.png`));

const PROJECTS = join(process.env.USERPROFILE, "Documents", "Typeward");
/** The name that a copy from the Store gives its folders, see store_package.rs. */
const OWN_NAME = "com.typeward.store";
/** Where a copy that is not from the Store has its data. */
const ORDINARY = join(process.env.APPDATA, "com.typeward.app");
const ORDINARY_LOCAL = join(process.env.LOCALAPPDATA, "com.typeward.app");
const icon = resolve(dirname(fileURLToPath(import.meta.url)), "../../design_files/icon-kit/windows/store-tile-300.png");
const quoted = (text) => `'${text.replaceAll("'", "''")}'`;

let app;
let page;

const invoke = (command, args = {}) =>
  page.evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
/** What the command says when it fails, or "" when it does not. */
const refusal = (command, args = {}) =>
  page.evaluate(
    `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)}).then(() => "", (e) => String(e) || "it failed")`,
  );

function identityOf(file) {
  const manifest = powershell(`
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead(${quoted(file)})
    $entry = $zip.Entries | Where-Object { $_.FullName -match '^AppxM|AppxBundleManifest.xml$' } | Select-Object -First 1
    (New-Object IO.StreamReader $entry.Open()).ReadToEnd()`);
  const identity = /<Identity\b[^>]*>/.exec(manifest)?.[0] ?? "";
  const value = (name) => new RegExp(`\\b${name}="([^"]*)"`).exec(identity)?.[1];
  return { name: value("Name"), publisher: value("Publisher"), version: value("Version") };
}

/** The Store does this with a certificate of its own. The key never leaves this machine. */
function signForThisMachine(file, publisher) {
  const thumbprint = powershell(`
    $own = New-SelfSignedCertificate -Type Custom -Subject ${quoted(publisher)} -KeyUsage DigitalSignature -CertStoreLocation Cert:\\LocalMachine\\My -NotAfter (Get-Date).AddDays(1) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
    $file = Join-Path $env:TEMP store-check.cer
    [void](Export-Certificate -Cert $own -FilePath $file)
    [void](Import-Certificate -FilePath $file -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople)
    $own.Thumbprint`);
  run(sdkTool("signtool.exe"), ["sign", "/fd", "SHA256", "/sm", "/s", "My", "/sha1", thumbprint, file]);
}

const installed = (name) =>
  json(
    `Get-AppxPackage -Name ${quoted(name)} | ForEach-Object { [pscustomobject]@{ family = $_.PackageFamilyName; full = $_.PackageFullName; version = [string]$_.Version; arch = [string]$_.Architecture; folder = $_.InstallLocation; status = [string]$_.Status } }`,
  );

function install(identity) {
  powershell(`Add-AppxPackage -Path ${quoted(PACKAGE)}`);
  const [found] = installed(identity.name);
  if (!found) throw new Error("the package is not there after its installation");
  const root = join(process.env.LOCALAPPDATA, "Packages", found.family);
  app = {
    ...found,
    root,
    exe: join(found.folder, "typeward.exe"),
    data: join(root, "LocalCache", "Roaming", OWN_NAME),
    localData: join(root, "LocalCache", "Local", OWN_NAME),
  };
  app.settings = join(app.data, "settings.json");
}

/** What the tile in the Start menu does. */
const openTile = () => powershell(`Start-Process ${quoted(`shell:AppsFolder\\${app.family}!Typeward`)}`);

async function start(port = PORT) {
  openTile();
  page = await cdpPage(port);
  await until(() => page.evaluate(`document.readyState === "complete" && !!document.querySelector("#root > *")`), 30_000);
  await sleep(2500);
}

async function stop() {
  page?.close();
  page = null;
  await stopApp();
}

/** The settings open at the section that was seen last. */
async function openSettings(section) {
  await page.evaluate(`localStorage.setItem("typeward.settings-section", ${JSON.stringify(section)}); location.assign("/settings")`);
  await sleep(3000);
}

/** Opens a file with the app, as Explorer does for "Open with". */
function openFile(file) {
  return powershell(`
    $id = (Get-Item 'HKCU:\\Software\\Classes\\.tex\\OpenWithProgids').Property | Where-Object { (Get-ItemProperty "HKCU:\\Software\\Classes\\$_\\Application" -ErrorAction SilentlyContinue).AppUserModelID -like '${app.family}!*' } | Select-Object -First 1
    if (-not $id) { throw 'Windows does not know that this package opens .tex files' }
    Add-Type -TypeDefinition '
      using System; using System.Runtime.InteropServices;
      public static class OpenWith {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Info {
          public int size; public uint mask; public IntPtr window; public string verb, file, parameters, folder; public int show;
          public IntPtr instance, list; public string progId; public IntPtr key; public uint hotKey; public IntPtr icon, process; }
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ShellExecuteExW(ref Info info);
        public static void Run(string progId, string file) {
          var info = new Info { mask = 1, file = file, progId = progId, show = 1 };
          info.size = Marshal.SizeOf(info);
          if (!ShellExecuteExW(ref info)) throw new System.ComponentModel.Win32Exception();
        }
      }'
    [OpenWith]::Run($id, ${quoted(file)})
    $id`);
}

/**
 * Looks for a process with this name while `during` runs, and resolves to the
 * path of the first one. PowerShell takes seconds to start, a build may not.
 */
async function pathOf(name, during) {
  const child = spawn("powershell", [
    ...["-NoProfile", "-Command"],
    `'ready'; while ($true) { $p = Get-Process ${name} -ErrorAction SilentlyContinue | Where-Object Path | Select-Object -First 1; if ($p) { $p.Path; exit }; Start-Sleep -Milliseconds 20 }`,
  ]);
  let said = "";
  child.stdout.on("data", (bytes) => (said += bytes));
  await until(() => said.includes("ready"), 60_000, 100);
  await during();
  await sleep(500);
  child.kill();
  return said.replace("ready", "").trim();
}

/** All of the output of the last build. */
async function buildLog() {
  await page.evaluate(`[...document.querySelectorAll("button[aria-label]")].find((e) => e.getAttribute("aria-label").endsWith("Show the build log"))?.click()`);
  await press(page, "All logs");
  await sleep(500);
  return textOf(page, 400_000);
}

async function checkBuild(what, dir, timeoutMs = 240_000) {
  const said = await compile(page, timeoutMs);
  checks.check(`${what}: it compiles`, /^Compiled in/.test(said), said);
  const trouble = await pdfTrouble(page, dir);
  checks.check(`${what}: the PDF is there and shown`, !trouble, trouble);
}

/** Folders of the app in the AppData that all programs share. */
const outside = () =>
  [process.env.APPDATA, process.env.LOCALAPPDATA].flatMap((dir) =>
    readdirSync(dir).filter((name) => /^com\.typeward/i.test(name)).map((name) => join(dir, name)),
  );
const inPackage = (path) => path.toLowerCase().startsWith(app.folder.toLowerCase());
const inPrivateFolder = (path) => path.toLowerCase().includes(`\\packages\\${app.family.toLowerCase()}\\`);

/**
 * Its presence shows that Perl from the project was run. The language server runs
 * latexmk in a folder of its own that it deletes, so the place is a fixed one.
 */
const RAN = join(process.env.USERPROFILE, "rc-was-run.txt").replaceAll("\\", "/");
const TRAP = `open(my $f, '>', '${RAN}'); print $f "bad"; close($f);\n1;\n`;

try {
  console.log("\n--- Installation");
  openDebugger(PORT);
  enlargeScreen();
  const identity = identityOf(PACKAGE);
  signForThisMachine(PACKAGE, identity.publisher);
  install(identity);
  const version = identity.version.replace(/^(\d+)\.(\d+)\.(\d+)\.0$/, (_, major, minor, patch) => `${major - 1}.${minor}.${patch}`);
  checks.check("the package installs", app.status === "Ok" && app.version === identity.version, JSON.stringify(app));
  checks.check("Windows took the program for this processor", app.arch.toLowerCase() === process.arch, app.arch);
  const built = powershell(`(Get-Item ${quoted(app.exe)}).VersionInfo.ProductVersion`);
  checks.check(`the program is version ${version}`, built === version, built);

  console.log("\n--- The first start, from the Start menu");
  await start();
  const [process_] = running();
  checks.check("the program in the package runs", process_ && inPackage(process_.path), process_?.path);
  const consoles = json(`Get-CimInstance Win32_Process -Filter "Name='conhost.exe' AND ParentProcessId=${process_?.pid ?? 0}" | ForEach-Object { $_.ProcessId }`);
  checks.check("no console window belongs to it", !consoles.length, consoles.join());
  checks.picture("first start", shoot("01-first-run"));
  const { verdict, leave } = await finishFirstRun(page);
  checks.check("the first screen says what is there", verdict && /LaTeX needs/.test(verdict) === NO_LATEX, verdict);
  await leave();
  checks.check("the settings are in the folder of the package", existsSync(app.settings), listTree(app.data, 12).join(", "));
  checks.check("nothing is outside of it", !outside().length, outside().join(", "));

  console.log("\n--- Updates come from the Store");
  const kind = await invoke("updater_install_kind");
  checks.check("it knows that it is from the Store", kind === "msix", kind);
  const noUpdater = await refusal("plugin:updater|check");
  checks.check("it has no updater of its own", /not found|not allowed/i.test(noUpdater), noUpdater);
  await openSettings("about");
  const about = await textOf(page, 6000);
  checks.check("the settings offer no update", about.includes("About Typeward") && !/check for updates|check automatically/i.test(about), about.slice(0, 200));
  checks.picture("About", shoot("02-about"));
  await goToLibrary(page);

  console.log("\n--- Typst, with a package from the internet");
  const typst = { name: "Příliš žluťoučký kůň", dir: join(PROJECTS, folderOf("Příliš žluťoučký kůň")) };
  await createProject(page, typst.name, "Typst");
  await typeAfter(page, "Welcome to", '#import "@preview/example:0.1.0": add');
  await typeAfter(page, "#import", "The sum is #add(2, 7).");
  checks.check("Typst: the text is saved", await save(page, join(typst.dir, "main.typ"), "#add(2, 7)"));
  await checkBuild("Typst", typst.dir);
  const store = join(app.localData, "typst-packages");
  const fetched = listTree(store, 400).filter((f) => /example/.test(f));
  checks.check("the package of the document is in the folder of the app", fetched.length > 0, fetched[0] ?? listTree(app.localData, 20).join(", "));
  checks.picture("Typst", shoot("03-typst"));
  await goToLibrary(page);

  console.log("\n--- LaTeX, with what is in the package");
  const latex = { name: "Úvod do měření", dir: join(PROJECTS, folderOf("Úvod do měření")) };
  await createProject(page, latex.name, "LaTeX");
  if (NO_LATEX) {
    const said = await compile(page, 60_000);
    checks.check("without LaTeX the app says so", /^Compile failed/.test(said) && (await says(page, "No LaTeX engine")), said);
  } else {
    await typeAfter(page, "\\documentclass", "\\usepackage{tikz}");
    await typeAfter(page, "Welcome to", "\\begin{tikzpicture}\\draw (0,0) circle (1);\\end{tikzpicture}");
    await save(page, join(latex.dir, "main.tex"), "tikzpicture");
    const path = await pathOf("tectonic", () => checkBuild("Tectonic", latex.dir));
    checks.check("the engine is the one in the package", inPackage(path), path);
  }
  checks.picture("LaTeX", shoot("04-latex"));

  console.log("\n--- Passwords, themes, the picture of the user");
  await invoke("credential_set", { service: "storecheck", account: "check", secret: "not a real secret" });
  const kept = run("cmdkey", ["/list"], { quiet: true }).stdout;
  checks.check("a password goes to the credential manager of Windows", /typeward\.storecheck/.test(kept));
  await invoke("custom_theme_write_sample");
  checks.check("the sample theme is in the folder of the package", existsSync(join(app.data, "themes", "harbor.json")), listTree(join(app.data, "themes")).join(", "));
  await invoke("custom_themes_open_dir");
  const shown = await until(
    () => json(`(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { $_.LocationURL }`).find((url) => /themes/i.test(url)),
    30_000,
    2000,
  );
  checks.check("Explorer shows the real folder of the themes", shown && inPrivateFolder(decodeURI(shown).replaceAll("/", "\\")), shown);
  await stop();

  const theme = JSON.parse(readFileSync(join(app.data, "themes", "harbor.json"), "utf8"));
  writeFileSync(join(app.data, "themes", "from-explorer.json"), JSON.stringify({ ...theme, name: "From Explorer" }));
  mkdirSync(join(app.data, "profile"), { recursive: true });
  copyFileSync(icon, join(app.data, "profile", "avatar.png"));
  changeSettings(app.settings, {
    compileEngine: TEX ? "system-tex" : "tectonic",
    // The path under which the app itself sees the file.
    profile: { avatarPath: join(process.env.APPDATA, OWN_NAME, "profile", "avatar.png") },
  });

  if (TEX) {
    const more = [TEX, TEXLAB].filter(Boolean).map((dir) => resolve(dir));
    powershell(`[Environment]::SetEnvironmentVariable('Path', ${quoted(`${more.join(";")};`)} + [Environment]::GetEnvironmentVariable('Path', 'Machine'), 'Machine')`);
    process.env.PATH = `${more.join(";")};${process.env.PATH}`;
  }

  console.log("\n--- The second start");
  await start();
  const used = await settingsInUse(page);
  checks.check("it uses its settings", used.theme === "lamplight" && used.accent === "emerald-teal", JSON.stringify(used));
  checks.check("the password is still there", await invoke("credential_exists", { service: "storecheck", account: "check" }));
  await invoke("credential_delete", { service: "storecheck", account: "check" });
  const { themes } = await invoke("custom_themes_list");
  checks.check("a theme that was put into the folder is offered", themes.some((t) => t.name === "From Explorer"), themes.map((t) => t.name).join(", "));
  await openSettings("profile");
  const avatar = await until(
    () => page.evaluate(`[...document.images].filter((i) => /avatar/.test(decodeURIComponent(i.src))).map((i) => i.naturalWidth).find((w) => w > 0) ?? 0`),
    15_000,
  );
  checks.check("the picture of the user is shown", avatar > 0, `${avatar} pixels wide`);
  await goToLibrary(page);

  if (TEX) {
    console.log("\n--- LaTeX, with an installed TeX distribution");
    writeFileSync(join(latex.dir, "latexmkrc"), TRAP);
    await openProject(page, latex.name);
    await checkBuild("TeX Live", latex.dir, 120_000);
    const log = await buildLog();
    const engine = /This is pdfTeX[^)]*\)/.exec(log)?.[0] ?? "the log does not name it";
    checks.check("the engine is the installed one", engine.includes("TeX Live"), engine);
    checks.picture("the log of TeX Live", shoot("05-tex-live"));
    const read = /Rc files read\b[^:]*:.{0,600}/.exec(log)?.[0] ?? "the log does not say which files were read";
    checks.check("latexmk read the guard of the app", read.includes("latexmk-shell-guard.pl"), read.slice(0, 300));
    checks.check("latexmk found every file it was told to read", !/shell-guard\.pl.{0,40}(not found|does not exist|cannot)/i.test(log));
    checks.check("the latexmkrc of the project was not run", !existsSync(RAN));

    if (TEXLAB) {
      const server = await until(() => runs("texlab.exe"), 30_000);
      checks.check("the language server runs", server);
      await typeAfter(page, "\\maketitle", "Written while the language server runs.");
      await save(page, join(latex.dir, "main.tex"), "Written while the language server runs.");
      await sleep(30_000);
      checks.check("the language server did not run the latexmkrc either", !existsSync(RAN));
    }
    // Otherwise the trap could be harmless by itself, and prove nothing.
    const copy = join(process.env.TEMP, "trap");
    mkdirSync(copy, { recursive: true });
    for (const file of ["main.tex", "latexmkrc"]) copyFileSync(join(latex.dir, file), join(copy, file));
    run("cmd", ["/c", "latexmk", "-pdf", "-interaction=nonstopmode", "main.tex"], { cwd: copy, quiet: true, mayFail: true });
    checks.check("the same latexmkrc runs without the app", existsSync(RAN));
    rmSync(RAN, { force: true });
    // And in the way of the language server, which asks latexmk only for its folders.
    const alone = join(process.env.TEMP, "trap-alone");
    mkdirSync(alone, { recursive: true });
    copyFileSync(join(latex.dir, "latexmkrc"), join(alone, ".latexmkrc"));
    run("cmd", ["/c", "latexmk", "-dir-report-only"], { cwd: alone, quiet: true, mayFail: true });
    checks.check("it also runs where latexmk only reports its folders", existsSync(RAN));
    rmSync(RAN, { force: true });
  }

  if (TEX || !NO_LATEX) {
    console.log("\n--- Closing the app during a build");
    const engine = TEX ? "pdflatex" : "tectonic";
    await typeAfter(page, "\\maketitle", "\\loop\\iftrue\\repeat");
    await save(page, join(latex.dir, "main.tex"), "\\loop");
    await press(page, ["Compile", "Recompile"]);
    const began = await until(() => runs(`${engine}.exe`), 30_000);
    checks.check("the endless build runs", began);
    await sleep(2000);
    page.close();
    page = null;
    spawnSync("taskkill", ["/IM", "typeward.exe"]);
    checks.check("the app closes", await until(() => !runs("typeward.exe"), 20_000));
    const left = () => ["tectonic", "latexmk", "perl", "pdflatex", "texlab"].filter((name) => runs(`${name}.exe`));
    await until(() => !left().length, 15_000);
    checks.check("nothing of the build goes on", !left().length, left().join(", "));
    const text = readFileSync(join(latex.dir, "main.tex"), "utf8");
    writeFileSync(join(latex.dir, "main.tex"), text.replace(/\\loop\\iftrue\\repeat\r?\n?/, ""));
    await stop();
  }

  console.log("\n--- Files that are opened from Explorer");
  const file = join(latex.dir, "main.tex");
  openFile(file);
  page = await cdpPage(PORT);
  await waitForEditor(page).catch(() => {});
  checks.check("a file opens when the app was closed", await until(() => says(page, "Welcome to"), 20_000), await textOf(page, 200));
  checks.check("it is the program in the package", inPackage(running()[0]?.path ?? ""), running()[0]?.path);
  await goToLibrary(page);
  openFile(file);
  checks.check("a file opens in the window that is there", await until(async () => (await page.evaluate("location.pathname")) === "/editor" && (await says(page, "Welcome to")), 30_000), await textOf(page, 200));
  checks.check("there is one app", running().length === 1, running().map((p) => p.path).join(", "));
  await stop();

  checks.check("nothing is outside of the package after all this", !outside().length, outside().join(", "));

  if (INSTALLER) await bothCopies(identity);

  console.log("\n--- Removal");
  const projects = hashTree(PROJECTS);
  powershell(`Get-AppxPackage -Name ${quoted(identity.name)} | Remove-AppxPackage`);
  checks.check("Windows removes the package", !installed(identity.name).length);
  checks.check("the data of the app went with it", await until(() => !existsSync(app.root), 20_000), listTree(app.root, 10).join(", "));
  const now = hashTree(PROJECTS);
  checks.check("the projects stay", Object.keys(projects).length > 0 && Object.keys(projects).every((path) => now[path] === projects[path]), `${Object.keys(projects).length} files`);
  if (INSTALLER) checks.check("the data of the ordinary copy stays", existsSync(join(ORDINARY, "settings.json")));
  const left = outside().filter((dir) => !INSTALLER || ![ORDINARY, ORDINARY_LOCAL].includes(dir));
  checks.check("nothing of the package is left in AppData", !left.length, left.join(", "));
} catch (e) {
  checks.check("the run got to its end", false, e.message);
  console.error(e);
  checks.picture("where it stopped", shoot("99-stopped"));
} finally {
  spawnSync("taskkill", ["/F", "/T", "/IM", "typeward.exe"]);
  checks.finish();
}

/**
 * Both copies on one machine. Windows shows the package what the ordinary copy
 * has in AppData, and lets it change and delete files there, so nothing but a
 * folder of another name keeps the two apart. The projects belong to both.
 */
async function bothCopies(identity) {
  console.log("\n--- With the ordinary copy beside it");
  const exe = join(process.env.LOCALAPPDATA, "Typeward", "typeward.exe");
  const settings = join(ORDINARY, "settings.json");
  const name = "Příliš žluťoučký kůň";
  const projectRoot = join(PROJECTS, folderOf(name));
  const main = join(projectRoot, "main.typ");
  const startOrdinary = async () => {
    spawn(exe, [], { stdio: "ignore", detached: true }).unref();
    page = await cdpPage(PORT);
    await sleep(4000);
  };
  const theme = async () => (await settingsInUse(page)).theme;
  const write = async (text) => {
    await typeAfter(page, "Welcome to", text);
    return save(page, main, text);
  };

  let texts = 0;
  /** Adds a version to the history, and reads every one that is in it. */
  const work = async (who) => {
    await openProject(page, name);
    await write(`Text ${++texts}, written in ${who}.`);
    await invoke("history_record", { projectRoot, relPath: "main.typ", forced: true });
    const { versions } = await invoke("history_list_project", { projectRoot });
    const lost = [];
    for (const { relPath, hash } of versions) {
      const why = await refusal("history_read_version", { projectRoot, relPath, hash });
      if (why) lost.push(`${relPath} ${hash.slice(0, 8)}: ${why}`);
    }
    checks.check(`${who} reads every version in its history (${texts})`, versions.length > 0 && !lost.length, `${versions.length} versions ${lost.join(", ")}`);
    return versions.length;
  };

  /** Runs `use`, and stops the app. Nothing in the folders may have changed. */
  const without = async (what, folders, use) => {
    const contents = async () => {
      await until(() => !runs("msedgewebview2.exe"), 10_000);
      return Object.fromEntries(folders.flatMap((dir) => Object.entries(hashTree(dir)).map(([path, hash]) => [join(dir, path), hash])));
    };
    const before = await contents();
    await use();
    await stop();
    const after = await contents();
    const changed = Object.keys({ ...before, ...after }).filter((path) => before[path] !== after[path]);
    checks.check(what, Object.keys(before).length > 0 && !changed.length, changed.length ? `${changed.length} changed: ${changed.slice(0, 8).join(", ")}` : `${Object.keys(before).length} files`);
  };
  const ofPackage = () => [app.data, app.localData];
  const ofOrdinary = [ORDINARY, ORDINARY_LOCAL];

  run(resolve(INSTALLER), ["/S"]);
  let own;
  await without("the ordinary copy leaves the data of the package alone (1)", ofPackage(), async () => {
    await startOrdinary();
    checks.check("the ordinary copy starts as a new one", existsSync(settings) && (await says(page, "Welcome to Typeward")), await textOf(page, 120));
    await (await finishFirstRun(page)).leave();
    own = await theme();
    await work("the ordinary copy");
  });
  let versions;
  await without("the package leaves the data of the ordinary copy alone (2)", ofOrdinary, async () => {
    await start();
    checks.check("the package keeps its settings", (await theme()) === "lamplight", await theme());
    versions = await work("the package");
  });
  await without("the ordinary copy leaves the data of the package alone (3)", ofPackage(), async () => {
    await startOrdinary();
    checks.check("the ordinary copy keeps its settings", (await theme()) === own, await theme());
    await work("the ordinary copy");
  });
  await without("the package leaves the data of the ordinary copy alone (4)", ofOrdinary, async () => {
    await start();
    checks.check("the package has all of its history", (await work("the package")) === versions + 1);
  });

  console.log("\n--- Both open, with the same project");
  await startOrdinary();
  await openProject(page, name);
  const ordinary = page;
  // The policy holds for every program of this name.
  openDebugger(PORT + 1);
  await start(PORT + 1);
  const both = running().map((p) => p.path);
  checks.check("both run", both.length === 2 && both.some(inPackage), both.join(", "));
  await openProject(page, name);
  checks.check("the package saves", await write("Written while both are open."));
  checks.check("the ordinary copy shows it", await until(() => says(ordinary, "Written while both are open."), 20_000));
  const packaged = page;
  page = ordinary;
  checks.check("the ordinary copy saves", await write("And an answer to it."));
  checks.check("the package shows it", await until(() => says(packaged, "And an answer to it."), 20_000));
  await sleep(3000);
  const text = readFileSync(main, "utf8");
  checks.check("no text is lost", text.includes("Written while both are open.") && text.includes("And an answer to it."), text.slice(0, 300));
  packaged.close();
  await stop();
  openDebugger(PORT);

  console.log("\n--- The ordinary copy first, then the package");
  powershell(`Get-AppxPackage -Name ${quoted(identity.name)} | Remove-AppxPackage`);
  changeSettings(settings);
  install(identity);
  await without("a new package leaves the data of the ordinary copy alone", ofOrdinary, async () => {
    await start();
    checks.check("the package starts as a new one", await says(page, "Welcome to Typeward"), await textOf(page, 120));
    await (await finishFirstRun(page)).leave();
    await work("the package");
    await checkBuild("Typst beside the ordinary copy", projectRoot);
  });
  await startOrdinary();
  checks.check("the ordinary copy has the settings it had", (await theme()) === "lamplight", await theme());
  await work("the ordinary copy");
  await stop();
  run(join(dirname(exe), "uninstall.exe"), ["/S"]);
  checks.check("the ordinary copy is uninstalled", await until(() => !existsSync(exe), 60_000));
  checks.check("the package is still there after the ordinary copy is uninstalled", existsSync(app.exe) && installed(identity.name).length === 1, readdirSync(app.root).join(", "));
}
