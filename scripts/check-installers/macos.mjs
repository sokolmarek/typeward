// macOS: the .dmg the way a person installs it, the menu bar and its shortcuts,
// a project written, compiled, saved and opened again, a title that can be read
// with every theme, and the update from the last published version.
//
//   node macos.mjs --old-app <.app.tar.gz> --new-dmg <.dmg> [--new-app <.app.tar.gz>]
//                  --version <x.y.z> --shots <folder>
//
// It installs into /Applications and deletes the data of the app, so it runs on
// throwaway machines only.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { folderOf, holds } from "./app.mjs";
import { Checks, arg, listTree, required, run, sha256, sleep, until } from "./lib.mjs";
import { describeShot, readTitle } from "./png.mjs";
import { SEEDED, changeSettings, checkKept, remember, seedProjects } from "./seed.mjs";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("This installs Typeward and deletes its data. It runs on GitHub's machines only.");
  process.exit(2);
}

const OLD_APP = resolve(required("old-app"));
const NEW_DMG = resolve(required("new-dmg"));
const NEW_APP = arg("new-app", null);
const VERSION = required("version");
const checks = new Checks(`macOS ${process.arch}`, resolve(arg("shots", "shots")));

const APP = "/Applications/Typeward.app";
const PROGRAM = join(APP, "Contents/MacOS/typeward");
const DATA = join(homedir(), "Library/Application Support/com.typeward.app");
const SETTINGS = join(DATA, "settings.json");
const PROJECTS = join(homedir(), "Documents/Typeward");

const here = dirname(fileURLToPath(import.meta.url));
const UI = join(mkdtempSync(join(tmpdir(), "ui-")), "macos-ui");
run("swiftc", ["-O", join(here, "macos-ui.swift"), "-o", UI]);

// A question on the screen can hold any of these up for good.
const quiet = { quiet: true, mayFail: true, timeout: 30_000 };
const osascript = (script) => run("osascript", ["-e", script], quiet).output.trim();
const systemEvents = (line) => osascript(`tell application "System Events" to ${line}`);
const pidOf = () => run("pgrep", ["-x", "typeward"], quiet).stdout.trim().split("\n")[0];
const windowCount = () => tree().filter((e) => e.role === "AXWindow").length;

function tree() {
  const pid = pidOf();
  const { stdout, code } = pid ? run(UI, ["tree", pid], quiet) : {};
  return code === 0 ? JSON.parse(stdout) : [];
}
const shownText = () =>
  tree()
    .map((e) => `${e.name} ${e.value}`)
    .join(" ")
    .replace(/\s+/g, " ");

function shoot(name) {
  const file = join(checks.shots, `${name}.png`);
  run("screencapture", ["-x", "-t", "png", file], quiet);
  return file;
}
const toFront = () => systemEvents('set frontmost of process "typeward" to true');

/** The title bar between the three buttons and the round corner, from the corner of the window. */
function titleBar(elements, window) {
  const buttons = elements.filter((e) => e.depth === 1 && e.role === "AXButton");
  const x = Math.max(...buttons.map((e) => e.x + e.w)) - window.x + 8;
  return { x, y: buttons[0]?.y - window.y, w: window.w - x - 30, h: 16 };
}

/** Where the text and the preview are, for describeShot. */
function areas(elements, window, pdf) {
  const from = ({ x, y, w, h }) => ({ x: x - window.x, y: y - window.y, w, h });
  const text = elements.find((e) => e.role === "AXTextArea");
  const preview = elements.find((e) => e.name === "PDF pages");
  // A long text reaches out of its window. The preview does not, and is as high
  // as the text with the bars above and below it, 30 points each.
  const editor = text && preview && from({ ...text, y: preview.y + 30, h: preview.h - 60 });
  return { editor, [pdf ? "page" : "preview"]: preview && from(preview) };
}

/**
 * The whole screen to look at, and the window alone to judge: the Dock is never
 * blank. `published` is for the version that stays as it is.
 */
async function picture(name, { editor = false, pdf = false, published = false } = {}) {
  toFront();
  await sleep(1500);
  shoot(name);
  const file = join(checks.shots, `${name}-window.png`);
  const wanted = {};
  let bar;
  // The preview draws its page a moment after the text.
  await until(() => {
    const elements = tree();
    const window = elements.find((e) => e.role === "AXWindow") ?? { x: 0, y: 0, w: 1, h: 1 };
    bar = titleBar(elements, window);
    if (editor || pdf) Object.assign(wanted, areas(elements, window, pdf));
    run("screencapture", ["-x", "-t", "png", `-R${window.x},${window.y},${window.w},${window.h}`, file], quiet);
    return existsSync(file) && describeShot(readFileSync(file), wanted).ok;
  }, 10_000, 1000);
  checks.picture(name, file, wanted);
  if (published || !existsSync(file)) return;
  const { readable, detail } = readTitle(readFileSync(file), bar);
  checks.check(`the title can be read: ${name}`, readable, detail);
}

/** Clicks the element with this name, as soon as there is one. */
async function press(name, { roles = /Button|Radio|CheckBox|Link/, inside = false, timeoutMs = 15_000 } = {}) {
  const fits = (e) => e.name === name || e.name.startsWith(`${name} `) || (inside && e.name.includes(name));
  const hit = await until(
    () =>
      tree()
        .filter((e) => roles.test(e.role) && e.w > 0 && fits(e))
        .sort((a, b) => a.name.length - b.name.length)[0],
    timeoutMs,
  );
  if (!hit) throw new Error(`nothing named "${name}" to press; the window has: ${shownText().slice(0, 800)}`);
  // A long document reaches below its window, and there is the Dock.
  const window = tree().find((e) => e.role === "AXWindow") ?? hit;
  const middle = (from, size, start, length) => (Math.max(from, start) + Math.min(from + size, start + length)) / 2;
  run(UI, ["click", String(middle(hit.x, hit.w, window.x, window.w)), String(middle(hit.y, hit.h, window.y, window.h))], { quiet: true });
}

/** macOS asks before an app may read the Documents folder, and the user says yes. */
let asked = 0;
function allowDocuments() {
  const buttons = systemEvents('get name of buttons of window 1 of process "UserNotificationCenter"');
  const yes = /\b(Allow|OK)\b/.exec(buttons)?.[1];
  if (!yes) return false;
  shoot(`macos-permission-${++asked}`);
  checks.note("macOS asks", systemEvents('get value of static texts of window 1 of process "UserNotificationCenter"'));
  systemEvents(`click button "${yes}" of window 1 of process "UserNotificationCenter"`);
  return true;
}

const keystroke = (key) => systemEvents(`keystroke "${key}" using command down`);
const type = (text) => systemEvents(`keystroke "${text}"`);

async function start() {
  run("open", [APP], { mayFail: true, timeout: 30_000 });
  const up = await until(() => {
    allowDocuments();
    return windowCount() > 0;
  }, 60_000);
  // The page comes a moment after the window.
  await until(() => shownText().length > 100, 30_000);
  toFront();
  await sleep(2000);
  allowDocuments();
  return up;
}

/** Compiles with the menu key, and looks for what was typed in the PDF. */
async function compile(what, dir, text) {
  const pdf = join(dir, "main.pdf");
  systemEvents("keystroke return using command down");
  const compiled = await until(() => {
    allowDocuments();
    return existsSync(pdf) && /Compiled in/.test(shownText());
  }, 240_000, 2000);
  checks.check(what, compiled, compiled ? "" : shownText().slice(0, 500));
  const printed = run(UI, ["pdf", pdf], quiet).stdout.replace(/\s+/g, " ");
  checks.check(`the PDF has what was typed: ${text}`, printed.includes(text), printed.slice(0, 200));
}

async function quit() {
  keystroke("q");
  const ended = await until(() => !pidOf(), 10_000);
  if (!ended) spawnSync("pkill", ["-x", "typeward"]);
  await sleep(1000);
  return ended;
}

function mountImage() {
  const mount = mkdtempSync(join(tmpdir(), "dmg-"));
  run("hdiutil", ["attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint", mount, NEW_DMG]);
  return mount;
}

function installFromImage() {
  const mount = mountImage();
  const inside = readdirSync(mount);
  checks.check("the disk image has the app and a way to Applications", inside.includes("Typeward.app") && inside.includes("Applications"), inside.join(", "));
  rmSync(APP, { recursive: true, force: true });
  run("ditto", [join(mount, "Typeward.app"), APP]);
  run("hdiutil", ["detach", mount], quiet);
}

const plist = (key) => run("defaults", ["read", join(APP, "Contents/Info"), key], quiet).stdout.trim();

/** The windows of another program: the questions of macOS, and its settings. */
function windowsOf(program) {
  const pid = run("pgrep", ["-x", program], quiet).stdout.trim().split("\n")[0];
  const { stdout } = pid ? run(UI, ["tree", pid], quiet) : {};
  return stdout ? JSON.parse(stdout) : [];
}
const textsIn = (elements) => elements.map((e) => e.name || e.value).filter(Boolean);

async function gatekeeper() {
  installFromImage();
  console.log("\n--- What macOS says about the download");
  run("sw_vers");
  run("spctl", ["--status"], { mayFail: true });
  // What a browser writes on everything it downloads.
  run("xattr", ["-r", "-w", "com.apple.quarantine", `0083;${Math.floor(Date.now() / 1000).toString(16)};Safari;`, APP]);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", APP], { mayFail: true });
  run("codesign", ["-dv", "--verbose=2", APP], { mayFail: true });
  run("spctl", ["--assess", "--type", "execute", "--verbose=4", APP], { mayFail: true });
  // It waits for an answer to what macOS asks.
  const opening = spawn("open", [APP], { stdio: "inherit" });
  await sleep(12_000);
  shoot("macos-01-gatekeeper");
  const asking = windowsOf("CoreServicesUIAgent");
  const said = textsIn(asking).join(" | ");
  checks.check("macOS says that it cannot verify a downloaded copy, as the docs do", said.includes("could not verify"), said);
  // It comes back over the app until somebody answers it.
  const no = asking.find((e) => e.role === "AXButton" && /^(Cancel|Done)$/.test(e.name));
  if (no) run(UI, ["click", String(no.x + no.w / 2), String(no.y + no.h / 2)], quiet);
  await until(() => windowsOf("CoreServicesUIAgent").length === 0, 5000);
  opening.kill();
  // The way that the docs send the user. An app that macOS calls damaged is not
  // listed there, and then there is none.
  run("open", ["x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security"], quiet);
  const offered = await until(() => textsIn(windowsOf("System Settings")).includes("Open Anyway"), 15_000);
  shoot("macos-01-privacy-settings");
  checks.check("System Settings has Open Anyway for it, as the docs say", offered);
  spawnSync("killall", ["System Settings"]);
  spawnSync("pkill", ["-x", "typeward"]);
  run("xattr", ["-r", "-d", "com.apple.quarantine", APP], { mayFail: true });
  await sleep(1000);
}

async function firstUse() {
  console.log("\n--- The first start");
  checks.check(`the app is version ${VERSION}`, plist("CFBundleShortVersionString") === VERSION, plist("CFBundleShortVersionString"));
  checks.check("a window opens", await start());
  await picture("macos-02-first-run");
  const elements = tree();
  console.log(elements.slice(0, 200).map((e) => `${" ".repeat(e.depth)}${e.role} ${JSON.stringify(e.name)} ${JSON.stringify(e.value.slice(0, 60))} ${e.x},${e.y} ${e.w}x${e.h}`).join("\n"));
  checks.check("the first-run screen knows what compiles here", await until(() => shownText().includes("Ready to compile LaTeX and Typst"), 30_000));
  const menus = JSON.parse(run(UI, ["menu", pidOf()], quiet).stdout || "[]");
  console.log(JSON.stringify(menus, null, 1));
  const items = Object.fromEntries(menus.flatMap((m) => m.items.map((i) => [`${m.name} > ${i.name}`, i.key])));
  const wanted = { "File > New Project": "N", "File > Save": "S", "File > Close Tab": "W", "Compile > Jump to PDF": "J" };
  const wrong = Object.entries(wanted).filter(([name, key]) => items[name] !== key);
  checks.check("the menu bar has its items with their keys", !wrong.length && menus.length >= 7, wrong.length ? `missing: ${wrong.map(([n]) => n).join()}` : menus.map((m) => m.name).join(", "));

  await press("Go to the library");
  checks.check("the library opens", await until(() => shownText().includes("New project"), 15_000));
  await picture("macos-03-library");

  console.log("\n--- A project, with the keys of the menu");
  keystroke("n");
  checks.check("Cmd+N asks for a new project", await until(() => tree().some((e) => e.role === "AXTextField" && /Name/.test(e.name)), 10_000));
  await picture("macos-04-new-project");
  await press("Name", { roles: /TextField/ });
  type("Paper on a Mac");
  await sleep(500);
  await press("Create");
  const dir = join(PROJECTS, folderOf("Paper on a Mac"));
  const file = join(dir, "main.tex");
  checks.check("the project is on the disk with its .typeward folder", await until(() => {
    allowDocuments();
    return existsSync(join(dir, ".typeward/project.json")) && existsSync(file);
  }, 30_000), listTree(dir, 8).length);
  await until(() => tree().some((e) => e.role === "AXTextArea"), 20_000);
  await sleep(2000);
  await press("", { roles: /TextArea/ });
  // Down to the empty last line, and up to the one that ends the document.
  systemEvents("key code 125 using command down");
  systemEvents("key code 126");
  systemEvents('keystroke "Written on a Mac." & return');
  await picture("macos-05-typed", { editor: true });
  keystroke("s");
  checks.check("what was typed is on the disk, inside the document", await until(() => holds(file, "Written on a Mac.\n\\end{document}"), 5000, 100), readFileSync(file, "utf8").slice(-120));
  await compile("Cmd+Return compiles LaTeX with the bundled Tectonic", dir, "Written on a Mac.");
  await picture("macos-06-compiled", { pdf: true });

  keystroke(",");
  checks.check("Cmd+comma opens the settings", await until(() => /Appearance/.test(shownText()) && /Search settings/.test(shownText()), 10_000));
  await picture("macos-07-settings");
  systemEvents("key code 53");
  checks.check("Escape goes back to the project", await until(() => tree().some((e) => e.role === "AXTextArea"), 10_000));

  keystroke("w");
  checks.check("Cmd+W closes the file and keeps the window", (await until(() => !tree().some((e) => e.role === "AXTextArea"), 10_000)) && windowCount() === 1);
  await picture("macos-08-file-closed");
  keystroke("w");
  const closed = await until(() => windowCount() === 0, 10_000);
  checks.check("Cmd+W without a file closes the window", closed, closed ? "" : `it shows: ${shownText().slice(0, 300)}`);
  if (!closed) shoot("macos-08-window-still-open");
  await until(() => !pidOf(), 5000);
  checks.note("after the last window", pidOf() ? "the app goes on running" : "the app has ended");
  if (pidOf()) await quit();

  console.log("\n--- Opened again");
  checks.check("the app opens again", await start());
  checks.check("the library lists the project", await until(() => shownText().includes("Paper on a Mac"), 15_000));
  checks.check("its .typeward folder is still there", existsSync(join(dir, ".typeward/project.json")));
  await press("Paper on a Mac", { inside: true });
  checks.check("the project has its text", await until(() => shownText().includes("Written on a Mac."), 20_000));
  await picture("macos-09-opened-again", { pdf: true });
  checks.check("Cmd+Q ends the app", await quit());
}

/**
 * The title bar has the look of the system and the page that of the theme, so
 * each has to fit the other: at the start, and after a change in the settings.
 */
async function themes() {
  const setDark = (dark) => systemEvents(`tell appearance preferences to set dark mode to ${dark}`);
  const before = systemEvents("tell appearance preferences to get dark mode");
  try {
    for (const [system, fits, other] of [["light", "Daylight", "Lamplight"], ["dark", "Lamplight", "Daylight"]]) {
      console.log(`\n--- Every theme on a ${system} system`);
      setDark(system === "dark");
      changeSettings(SETTINGS, { theme: other.toLowerCase() });
      await start();
      await picture(`macos-20-${system}-system-${other}`);
      keystroke(",");
      for (const theme of [fits, other, "System"]) {
        await press(theme, { roles: /Radio/ });
        const chosen = () => JSON.parse(readFileSync(SETTINGS, "utf8")).theme === theme.toLowerCase();
        checks.check(`the settings change the theme to ${theme}`, await until(chosen, 10_000));
        await picture(`macos-21-${system}-system-changed-to-${theme}`);
      }
      await quit();
    }
  } finally {
    setDark(before === "true");
  }
}

/** The same steps as tauri-plugin-updater: unpack beside, move the old copy away, move the new one in. */
function replaceApp(archive) {
  const fresh = mkdtempSync(join(tmpdir(), "tauri_updated_app"));
  const backup = mkdtempSync(join(tmpdir(), "tauri_current_app"));
  run("tar", ["-xzf", archive, "-C", fresh, "--strip-components", "1"]);
  run("mv", [APP, join(backup, "current_app")]);
  run("mv", [fresh, APP]);
  run("touch", [APP]);
}

async function update() {
  console.log("\n--- The last version, used for a while");
  for (const dir of [APP, DATA, PROJECTS, join(homedir(), "Library/WebKit/com.typeward.app")]) rmSync(dir, { recursive: true, force: true });
  run("tar", ["-xzf", OLD_APP, "-C", "/Applications"]);
  const oldProgram = sha256(PROGRAM);
  checks.check("the last version starts", await start(), plist("CFBundleShortVersionString"));
  checks.check("it writes its settings at the first start", await until(() => existsSync(SETTINGS), 20_000));
  await quit();
  seedProjects(PROJECTS);
  changeSettings(SETTINGS, { compileEngine: "tectonic" });
  await start();
  const listsAll = () => {
    const text = shownText();
    return SEEDED.every((p) => text.includes(p.name));
  };
  checks.check("the last version lists the projects", await until(listsAll, 15_000));
  await picture("macos-10-last-version", { published: true });
  await quit();

  console.log("\n--- The update");
  const before = remember(SETTINGS, PROJECTS);
  let archive = NEW_APP;
  if (!archive) {
    // A build that is not a release has no such archive, so it is packed the same way.
    const mount = mountImage();
    archive = join(tmpdir(), "Typeward.app.tar.gz");
    run("tar", ["-czf", archive, "-C", mount, "Typeward.app"]);
    run("hdiutil", ["detach", mount], quiet);
  }
  replaceApp(resolve(archive));
  checks.check("the program was replaced", sha256(PROGRAM) !== oldProgram);
  checks.check(`the app is version ${VERSION}`, plist("CFBundleShortVersionString") === VERSION, plist("CFBundleShortVersionString"));
  const askedBefore = asked;
  checks.check("the new version starts", await start());
  checks.check("the new version lists the projects", await until(listsAll, 15_000));
  checks.note("macOS asks about the Documents folder again after an update", asked > askedBefore ? "yes" : "no");
  await picture("macos-11-updated");
  checkKept(checks, "after the update", before, SETTINGS, PROJECTS);
  await press("Tea in Typst", { inside: true });
  checks.check("an older project opens", await until(() => shownText().includes("How a Cup of Tea Cools"), 20_000));
  // These settings have autosave off.
  const file = join(PROJECTS, "Tea in Typst", "main.typ");
  await press("", { roles: /TextArea/ });
  systemEvents("key code 125 using command down");
  systemEvents('keystroke return & "Typed after the update."');
  await until(() => shownText().includes("Typed after the update."), 10_000);
  await picture("macos-12-updated-project", { editor: true });
  await sleep(2500);
  const early = holds(file, "Typed after the update.");
  keystroke("s");
  const saved = await until(() => holds(file, "Typed after the update."), 5000, 100);
  checks.check("Cmd+S saves, and nothing did before", saved && !early, early ? "it was on the disk before" : "");
  await compile("Typst compiles", dirname(file), "Typed after the update.");
  await picture("macos-13-updated-compiled", { pdf: true });
  await quit();
}

try {
  if (existsSync(DATA) || existsSync(APP)) throw new Error("Typeward is or was installed here; this needs a clean machine");
  mkdirSync(checks.shots, { recursive: true });
} catch (e) {
  console.error(e);
  process.exit(2);
}
// One after the other, and the next also when one stops.
for (const [name, part] of Object.entries({ download: gatekeeper, "first use": firstUse, themes, update })) {
  try {
    await part();
  } catch (e) {
    checks.check(`the part "${name}" got to its end`, false, e.message);
    console.error(e);
    shoot(`macos-99-stopped-${name.replace(" ", "-")}`);
  }
  spawnSync("pkill", ["-x", "typeward"]);
  await until(() => !pidOf(), 10_000);
}
checks.finish();
