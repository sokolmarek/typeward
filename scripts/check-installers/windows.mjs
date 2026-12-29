// Windows: the update from the last published version, exactly as the updater
// of that version starts it, then the installed program, then the uninstaller,
// and last a fresh installation.
//
//   node windows.mjs --old <setup.exe> --new <setup.exe> --version <x.y.z>
//                    --shots <folder> [--no-latex]
//
// It installs into the account it runs in and deletes the data of the app there,
// so it runs on throwaway machines only.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { textOf } from "./app.mjs";
import { cdpPage } from "./cdp-page.mjs";
import { Checks, arg, flag, hashTree, listTree, required, run, sha256, sleep, until } from "./lib.mjs";
import { SEEDED, changeSettings, checkKept, remember, seedProjects, settingsInUse } from "./seed.mjs";
import { enlargeScreen, json, onlyOnThrowawayMachines, openDebugger, powershell, running, runs, shootWindow, stopApp } from "./windows-lib.mjs";

onlyOnThrowawayMachines();

const OLD = resolve(required("old"));
const NEW = resolve(required("new"));
const VERSION = required("version");
const NO_LATEX = flag("no-latex");
const PORT = 9340;
const checks = new Checks(`Windows ${process.arch}`, resolve(arg("shots", "shots")));

const INSTALLED = join(process.env.LOCALAPPDATA, "Typeward");
const EXE = join(INSTALLED, "typeward.exe");
const DATA = join(process.env.APPDATA, "com.typeward.app");
const LOCAL_DATA = join(process.env.LOCALAPPDATA, "com.typeward.app");
const SETTINGS = join(DATA, "settings.json");
const PROJECTS = join(process.env.USERPROFILE, "Documents", "Typeward");
const verify = resolve(dirname(fileURLToPath(import.meta.url)), "../verify-release.mjs");

const installedEntries = () =>
  json(
    `Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Typeward*' } | ForEach-Object { [pscustomobject]@{ name = $_.DisplayName; version = $_.DisplayVersion; uninstall = $_.UninstallString } }`,
  );

function startApp() {
  spawn(EXE, [], { stdio: "ignore", detached: true }).unref();
}

const shoot = (name) => shootWindow(join(checks.shots, `${name}.png`));

async function drive(project, extra) {
  const result = spawnSync(
    process.execPath,
    [verify, "--exe", EXE, "--port", String(PORT), "--shots", checks.shots, ...(project ? ["--project", project] : []), ...extra],
    { encoding: "utf8", timeout: 6 * 60_000 },
  );
  console.log(result.stdout, result.stderr);
  await stopApp();
  const verdict = /(FAILED|OK): .*/.exec(result.stdout)?.[0] ?? "it said nothing";
  checks.check(`verify-release ${project ?? "on a fresh installation"}`, result.status === 0, verdict);
}

try {
  openDebugger(PORT);
  enlargeScreen();
  console.log("\n--- The last version, used for a while");
  checks.check("nothing is installed before", !existsSync(EXE) && installedEntries().length === 0);
  const foldersBefore = userFolders();
  run(OLD, ["/S"]);
  checks.check("the last version is installed", existsSync(EXE), installedEntries().map((e) => e.version).join());
  startApp();
  checks.check("it writes its settings at the first start", await until(() => existsSync(SETTINGS), 60_000));
  checks.picture("last version, first start", shoot("windows-01-last-version"));
  await stopApp();

  seedProjects(PROJECTS);
  changeSettings(SETTINGS, { compileEngine: NO_LATEX ? "system-tex" : "tectonic" });
  startApp();
  let page = await cdpPage(PORT);
  await sleep(4000);
  const usedBefore = await settingsInUse(page);
  const listedBefore = await textOf(page, 4000);
  checks.check("the last version uses the changed settings", usedBefore.theme === "lamplight" && usedBefore.accent === "emerald-teal", JSON.stringify(usedBefore));
  checks.check("the last version lists the projects", SEEDED.every((p) => listedBefore.includes(p.name)));
  checks.picture("last version with projects", shoot("windows-02-last-version-library"));
  page.close();

  console.log("\n--- The update, as the updater starts it");
  const oldHash = sha256(EXE);
  const before = remember(SETTINGS, PROJECTS);
  const began = new Date();
  // tauri-plugin-updater writes the download into a folder like this one, hands
  // it to ShellExecuteW with this line, and exits without waiting.
  const installer = join(mkdtempSync(join(tmpdir(), `Typeward-${VERSION}-updater-`)), `Typeward-${VERSION}-installer.exe`);
  copyFileSync(NEW, installer);
  powershell(`Start-Process -FilePath '${installer}' -ArgumentList '/P /R /UPDATE /ARGS'`);
  spawnSync("taskkill", ["/F", "/IM", "typeward.exe"]);

  checks.check("the installer ends by itself", await until(() => !runs(basename(installer)), 180_000), `after ${Math.round((Date.now() - began) / 1000)} s`);
  const restarted = await until(() => running().find((p) => new Date(p.started) > began), 60_000);
  checks.check("the app starts again by itself", restarted && restarted.path.toLowerCase() === EXE.toLowerCase(), restarted && `${restarted.command} at ${restarted.started}`);
  checks.check("the program was replaced", existsSync(EXE) && sha256(EXE) !== oldHash);
  const productVersion = powershell(`(Get-Item '${EXE}').VersionInfo.ProductVersion`);
  checks.check(`the program is version ${VERSION}`, productVersion === VERSION, productVersion);
  const entries = installedEntries();
  checks.check(`one entry in the list of installed programs, with ${VERSION}`, entries.length === 1 && entries[0].version === VERSION, JSON.stringify(entries));
  checks.picture("after the update", shoot("windows-03-restarted"));
  checkKept(checks, "after the update", before, SETTINGS, PROJECTS);
  await stopApp();

  console.log("\n--- The new version");
  startApp();
  page = await cdpPage(PORT);
  await sleep(4000);
  const used = await settingsInUse(page);
  const listed = await textOf(page, 4000);
  checks.check("the new version uses the changed settings", used.theme === "lamplight" && used.accent === "emerald-teal", JSON.stringify(used));
  checks.check("the new version lists the projects", SEEDED.every((p) => listed.includes(p.name)));
  page.close();
  await stopApp();
  for (const { name, format } of SEEDED) {
    await drive(name, ["--compile", ...(format === "latex" && NO_LATEX ? ["--without-latex"] : [])]);
  }
  checkKept(checks, "after using it", { ...before, projects: sources(before.projects) }, SETTINGS, PROJECTS);

  console.log("\n--- Uninstall");
  await uninstall("the update");
  checks.check("the projects stay", Object.keys(sources(before.projects)).every((f) => hashTree(PROJECTS)[f]), PROJECTS.split("\\").slice(-2).join("\\"));
  checks.check("the settings stay", existsSync(SETTINGS));
  const stays = userFolders().filter((dir) => !foldersBefore.includes(dir));
  console.log(`What stays:\n${stays.flatMap((dir) => [dir, ...listTree(dir, 20).map((f) => `  ${f}`)]).join("\n")}`);
  checks.note("folders that are new in the account and stay", stays.map((dir) => dir.replace(`${process.env.USERPROFILE}\\`, "")).join(", "));

  console.log("\n--- A fresh installation");
  for (const dir of [DATA, LOCAL_DATA, PROJECTS]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  run(NEW, ["/S"]);
  checks.check("the new version installs on a clean machine", existsSync(EXE) && installedEntries()[0]?.version === VERSION);
  await drive(null, ["--seed", "--compile", ...(NO_LATEX ? ["--without-latex"] : [])]);
  await uninstall("the fresh installation");
} catch (e) {
  checks.check("the run got to its end", false, e.message);
  console.error(e);
  checks.picture("where it stopped", shoot("windows-99-stopped"));
} finally {
  spawnSync("taskkill", ["/F", "/T", "/IM", "typeward.exe"]);
  checks.finish();
}

/** The folders where programs keep what belongs to the user. */
function userFolders() {
  return [process.env.APPDATA, process.env.LOCALAPPDATA, join(process.env.USERPROFILE, "Documents")]
    .filter(existsSync)
    .flatMap((dir) => readdirSync(dir).map((name) => join(dir, name)));
}

/** Without what a compile writes and what the app keeps in .typeward. */
function sources(files) {
  return Object.fromEntries(Object.entries(files).filter(([path]) => !path.includes("/.typeward/")));
}

async function uninstall(what) {
  run(join(INSTALLED, "uninstall.exe"), ["/S"]);
  const gone = await until(() => !existsSync(EXE) && installedEntries().length === 0, 60_000);
  checks.check(`the uninstaller removes ${what}`, gone, existsSync(INSTALLED) ? `left in the program folder: ${listTree(INSTALLED, 10).join(", ")}` : "");
}
