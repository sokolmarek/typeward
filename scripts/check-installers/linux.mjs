// Linux: a first start on a clean machine, then the update from the last
// published version, both on a virtual screen and driven through tauri-driver.
//
//   dbus-run-session -- node linux.mjs --kind deb|rpm|AppImage --old <file>
//        --new <file> --version <x.y.z> --shots <folder> [--no-latex]
//        [--webdriver <file>]
//
// An AppImage has a WebKitGTK of its own, and only a WebKitWebDriver of the same
// version understands it.
//
// It installs packages, so it runs on throwaway machines only.

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  areasOf,
  compile,
  createProject,
  finishFirstRun,
  folderOf,
  goToLibrary,
  holds,
  openProject,
  path,
  pdfTrouble,
  save,
  says,
  textOf,
  typeAfter,
} from "./app.mjs";
import { Checks, arg, flag, listTree, required, run, sha256, sleep, until } from "./lib.mjs";
import { describeShot } from "./png.mjs";
import { SEEDED, changeSettings, checkKept, remember, seedProjects, settingsInUse } from "./seed.mjs";
import { webdriverPage } from "./webdriver-page.mjs";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("This installs and removes packages. It runs on GitHub's machines only.");
  process.exit(2);
}

const KIND = required("kind");
const OLD = resolve(required("old"));
const NEW = resolve(required("new"));
const VERSION = required("version");
const NO_LATEX = flag("no-latex");
/** More than this share of one processor, with nobody typing, is a fault. */
const IDLE_LIMIT = Number(arg("idle-limit", "5"));
const PORT = 4444;
const checks = new Checks(`Linux ${process.arch} .${KIND}`, resolve(arg("shots", "shots")));
const APPIMAGE = join(tmpdir(), "typeward-test", "Typeward.AppImage");
const APP = KIND === "AppImage" ? APPIMAGE : "/usr/bin/typeward";
// Containers run as root and have no sudo.
const asRoot = (program, args, options) =>
  process.getuid() === 0 ? run(program, args, options) : run("sudo", [program, ...args], options);

function install(file, { again = false } = {}) {
  if (KIND === "deb") asRoot("apt-get", ["install", "-y", ...(again ? ["--reinstall"] : []), file]);
  else if (KIND === "rpm") asRoot("dnf", [again ? "reinstall" : "install", "-y", file]);
  else {
    mkdirSync(join(APPIMAGE, ".."), { recursive: true });
    // A new file, as the updater does it: the old one can still be mounted.
    rmSync(APPIMAGE, { force: true });
    copyFileSync(file, APPIMAGE);
    chmodSync(APPIMAGE, 0o755);
  }
}

function uninstall() {
  if (KIND === "deb") asRoot("apt-get", ["purge", "-y", "typeward"]);
  else if (KIND === "rpm") asRoot("dnf", ["remove", "-y", "typeward"]);
  else rmSync(APPIMAGE);
}

const versionOf = {
  deb: () => run("dpkg-query", ["-W", "-f=${Version}", "typeward"], { quiet: true }).stdout,
  rpm: () => run("rpm", ["-q", "--qf", "%{VERSION}", "typeward"], { quiet: true }).stdout,
  // It is only a file, in no list of installed programs.
  AppImage: () => null,
}[KIND];

/** The program inside a package, to compare with the installed one. */
function programIn(file) {
  const dir = mkdtempSync(join(tmpdir(), "package-"));
  if (KIND === "deb") run("dpkg-deb", ["-x", file, dir], { quiet: true });
  else if (KIND === "rpm") run("sh", ["-c", `cd "${dir}" && rpm2cpio "${file}" | cpio -id --quiet`], { quiet: true });
  else return sha256(file);
  return sha256(join(dir, "usr/bin/typeward"));
}

function shootScreen(name) {
  const file = join(checks.shots, `${name}.png`);
  spawnSync("import", ["-window", "root", "-depth", "8", `PNG24:${file}`], { stdio: "inherit" });
  return file;
}

/** The window without its frame, where a place on the page is the same place in the picture. */
function shootWindow(name) {
  const file = join(checks.shots, `${name}-window.png`);
  rmSync(file, { force: true });
  const id = /^(0x\w+) .*Typeward$/m.exec(run("wmctrl", ["-l"], { quiet: true, mayFail: true }).stdout)?.[1];
  if (id) spawnSync("import", ["-window", id, "-depth", "8", `PNG24:${file}`], { stdio: "inherit" });
  return file;
}

/** The processes of the app with the ones of its webview, and the seconds of a processor each has used. */
function processorTime() {
  const used = {};
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const [, name, rest] = /\((.*)\) (.*)/s.exec(stat);
      if (!/^(typeward|WebKit(?!WebDriver))/.test(name)) continue;
      const fields = rest.split(" ");
      // Ended, but nothing in a container collects such processes.
      if (fields[0] === "Z") continue;
      used[`${name} ${pid}`] = (Number(fields[11]) + Number(fields[12])) / 100;
    } catch {
      // It ended while this looked.
    }
  }
  return used;
}
const appRuns = () => Object.keys(processorTime()).some((name) => name.startsWith("typeward "));

/** The rule of the app, see can_draw in lib.rs. GitHub's machines have at most a card0. */
const GRAPHICS_CARD = existsSync("/dev/dri") && readdirSync("/dev/dri").some((name) => name.startsWith("renderD"));

/**
 * What draws the page. An animation costs next to nothing with one renderer and
 * a whole processor with another, so no measurement counts for both.
 */
function renderer() {
  const webview = Object.keys(processorTime()).find((name) => name.startsWith("WebKitWebProces "));
  const environment = readFileSync(`/proc/${webview.split(" ")[1]}/environ`, "utf8").split("\0");
  const off = environment.find((line) => line.startsWith("WEBKIT_DISABLE_DMABUF_RENDERER="))?.split("=")[1] ?? "0";
  if (off !== "0") return "the software renderer, not that of ordinary computers";
  return `the accelerated renderer, that of ordinary computers, here with${GRAPHICS_CARD ? "" : "out"} a graphics card`;
}

/** A home folder of its own per account, so that a first start is one. */
class Account {
  home = mkdtempSync(join(tmpdir(), "home-"));
  settings = join(this.home, ".local/share/com.typeward.app/settings.json");
  projects = join(this.home, "Documents/Typeward");
  env = Object.fromEntries(
    Object.entries({ ...process.env, HOME: this.home }).filter(([name]) => !name.startsWith("XDG_") || name === "XDG_RUNTIME_DIR"),
  );

  startDriver() {
    const args = ["--port", String(PORT), "--native-port", String(PORT + 1), "--native-driver", arg("webdriver", "/usr/bin/WebKitWebDriver")];
    this.driver = spawn("tauri-driver", args, { env: this.env, stdio: "inherit" });
  }

  async stopDriver() {
    this.driver?.kill();
    this.driver = null;
    spawnSync("pkill", ["-x", "WebKitWebDriver"]);
    spawnSync("pkill", ["-x", "typeward"]);
    await until(() => !appRuns(), 10_000);
    await sleep(500);
  }

  async open() {
    this.startDriver();
    return webdriverPage(PORT, APP);
  }
}

/**
 * The screen to look at, and the window alone to judge. Not the page as the
 * driver sees it: a window that stays empty is one of the faults to find. In
 * WebKitGTK of Ubuntu 22.04 the driver also hangs when it is asked for a picture.
 */
async function shoot(name, areas) {
  await sleep(1200);
  let file;
  // Without a graphics card the window can lag seconds behind its page.
  await until(() => {
    file = shootWindow(name);
    return existsSync(file) && describeShot(readFileSync(file), areas).ok;
  }, 10_000, 1000);
  shootScreen(name);
  checks.picture(name, file, areas);
}

async function update() {
  console.log("\n--- The last version, used for a while");
  const account = new Account();
  install(OLD);
  checks.check("the last version is installed", existsSync(APP), KIND === "AppImage" ? "" : versionOf());
  const oldProgram = sha256(APP);
  // Started as from the menu, without a driver.
  const child = spawn(APP, [], { env: account.env, stdio: "inherit" });
  checks.check("it writes its settings at the first start", await until(() => existsSync(account.settings), 60_000));
  await sleep(6000);
  // It is published and stays as it is, so a fault of its window is no failure here.
  const { ok, detail } = describeShot(readFileSync(shootScreen(`${KIND}-01-last-version`)));
  checks.note("the window of the last version", ok ? detail : `it is empty: ${detail}`);
  child.kill();
  await until(() => !appRuns(), 10_000);

  seedProjects(account.projects);
  changeSettings(account.settings, { compileEngine: NO_LATEX ? "system-tex" : "tectonic" });
  if (ok) {
    const page = await account.open();
    await sleep(4000);
    const used = await settingsInUse(page);
    const listed = await textOf(page, 4000);
    checks.check("the last version uses the changed settings", used.theme === "lamplight" && used.accent === "emerald-teal", JSON.stringify(used));
    checks.check("the last version lists the projects", SEEDED.every((p) => listed.includes(p.name)));
    await shoot(`${KIND}-02-last-version-library`);
    await page.close();
    await account.stopDriver();
  }
  const before = remember(account.settings, account.projects);

  console.log("\n--- The update");
  if (KIND === "rpm") {
    // What the updater inside the app runs. It is stricter than dnf, which does
    // the update here so that the rest is still looked at.
    const direct = asRoot("rpm", ["-U", "--test", ...(versionOf() === VERSION ? ["--force"] : []), NEW], { mayFail: true });
    checks.check("rpm -U takes the package, as the updater inside the app needs it", direct.code === 0, direct.output.trim().slice(-300));
  }
  // apt and dnf leave a package of the same version alone.
  install(NEW, { again: versionOf() === VERSION });
  if (KIND !== "AppImage") checks.check(`version ${VERSION} is installed`, versionOf() === VERSION, versionOf());
  checks.check("the program was replaced by the one in the package", sha256(APP) === programIn(NEW) && sha256(APP) !== oldProgram);
  checkKept(checks, "after the update", before, account.settings, account.projects);

  const page = await account.open();
  await sleep(4000);
  const used = await settingsInUse(page);
  checks.check("the new version uses the changed settings", used.theme === "lamplight" && used.accent === "emerald-teal", JSON.stringify(used));
  const listed = await textOf(page, 4000);
  checks.check("the new version lists the projects", SEEDED.every((p) => listed.includes(p.name)));
  await shoot(`${KIND}-03-updated-library`);
  for (const { name, format, root } of SEEDED) {
    await openProject(page, name);
    // These settings have autosave off.
    const file = join(account.projects, name, root);
    const text = "Typed after the update.";
    await typeAfter(page, "Your Name", format === "latex" ? `% ${text}` : `// ${text}`);
    await sleep(2500);
    const early = holds(file, text);
    const saved = await save(page, file, text);
    checks.check(`${name}: Ctrl+S saves, and nothing did before`, saved && !early, early ? "it was on the disk before" : "");
    await build(page, name, format, join(account.projects, name), `${KIND}-04-updated-${format}`);
    await goToLibrary(page);
  }
  await page.close();
  await account.stopDriver();
}

async function build(page, name, format, dir, shot) {
  // The first LaTeX build downloads its packages.
  const result = await compile(page, format === "latex" ? 240_000 : 60_000);
  if (format === "latex" && NO_LATEX) {
    const told = await until(() => says(page, "No LaTeX engine"), 5000);
    checks.check(`${name}: a missing LaTeX is explained`, /^Compile failed/.test(result) && told, told ? result : await textOf(page));
  } else {
    const trouble = await pdfTrouble(page, dir);
    checks.check(`${name}: it compiles and shows its PDF`, /^Compiled in/.test(result) && !trouble, trouble ? `${result}; ${trouble}` : result);
  }
  await shoot(shot, await areasOf(page, { pdf: !(format === "latex" && NO_LATEX) }));
}

async function firstUse() {
  console.log("\n--- The first start on a clean machine");
  const account = new Account();
  install(NEW);
  let page = await account.open();
  checks.note("driven browser", JSON.stringify(page.capabilities).slice(0, 200));
  const { verdict, leave } = await finishFirstRun(page);
  checks.check("the first-run screen knows what compiles here", NO_LATEX ? /LaTeX needs one more thing/.test(verdict) : /Ready to compile LaTeX and Typst/.test(verdict), verdict);
  await shoot(`${KIND}-10-first-run`);
  await leave();
  await shoot(`${KIND}-11-empty-library`);

  const made = [
    { name: "Paper in LaTeX", format: "latex", label: "LaTeX", file: "main.tex", text: "Written on Linux in LaTeX." },
    { name: "Paper in Typst", format: "typst", label: "Typst", file: "main.typ", text: "Written on Linux in Typst." },
  ];
  for (const { name, format, label, file, text } of made) {
    await createProject(page, name, label);
    const dir = join(account.projects, folderOf(name));
    checks.check(`${name}: the project is on the disk`, existsSync(join(dir, file)) && existsSync(join(dir, ".typeward/project.json")), listTree(dir, 8).length);
    await typeAfter(page, "Welcome to", text);
    checks.check(`${name}: what was typed is on the disk`, await save(page, join(dir, file), text));
    await build(page, name, format, dir, `${KIND}-12-${format}`);
    if (format === "latex") await idle(page, true);
    await goToLibrary(page);
  }

  console.log("\n--- Closed and opened again");
  // The same request as from the button of the window.
  run("wmctrl", ["-c", "Typeward"]);
  checks.check("the app ends when its window is closed", await until(() => !appRuns(), 15_000));
  await account.stopDriver();
  page = await account.open();
  await until(async () => (await path(page)) === "/projects", 20_000);
  await sleep(3000);
  checks.check("the first-run screen does not come again", (await path(page)) === "/projects", await path(page));
  await shoot(`${KIND}-13-library-again`);
  for (const { name, format, text } of made) {
    await openProject(page, name);
    checks.check(`${name}: the text is still there`, await until(() => says(page, text), 10_000));
    const pdf = !(NO_LATEX && format === "latex");
    if (pdf) {
      const trouble = await pdfTrouble(page, join(account.projects, folderOf(name)));
      checks.check(`${name}: the PDF of the last time is shown`, !trouble, trouble);
    }
    await shoot(`${KIND}-14-${format}-again`, await areasOf(page, { pdf }));
    await goToLibrary(page);
  }
  const accelerated = renderer().startsWith("the accelerated");
  checks.check("without a graphics card the app chooses the software renderer", GRAPHICS_CARD || !accelerated, renderer());
  await page.close();
  await account.stopDriver();
  if (accelerated) return;

  // The app never chooses this one here. What it costs without a graphics card says
  // little about ordinary computers, but a jump means that the page draws more.
  console.log("\n--- With the renderer of ordinary computers");
  account.env.WEBKIT_DISABLE_DMABUF_RENDERER = "0";
  page = await account.open();
  await openProject(page, made[0].name);
  await idle(page, false);
  await page.close();
  await account.stopDriver();
}

async function idle(page, judged) {
  // The caret blinks only there, and that is where it is while somebody reads.
  await page.evaluate(`document.querySelector(".cm-content").focus()`);
  // Lets what follows a build come to its end: the preview, the index, the watcher.
  await sleep(10_000);
  const start = processorTime();
  await sleep(60_000);
  const end = processorTime();
  const used = Object.entries(end).map(([name, seconds]) => [name.split(" ")[0], seconds - (start[name] ?? 0)]);
  const share = (used.reduce((sum, [, seconds]) => sum + seconds, 0) / 60) * 100;
  const detail = `${share.toFixed(1)}% over 60 s: ${used.map(([name, seconds]) => `${name} ${seconds.toFixed(2)} s`).join(", ")}; moving in the page: ${(await page.evaluate(MOVING)) || "nothing"}`;
  if (judged) {
    checks.check(
      `an open project with nobody typing uses less than ${IDLE_LIMIT}% of a processor, with ${renderer()}`,
      used.length > 1 && share < IDLE_LIMIT,
      detail,
    );
  } else checks.note(`an open project with nobody typing, with ${renderer()}`, detail);
}

/** What the page animates, the usual reason why an idle window needs time. */
const MOVING = `document.getAnimations().filter((a) => a.playState === "running")
  .map((a) => (a.animationName ?? a.transitionProperty) + " on " + String(a.effect?.target?.className).slice(0, 60)).join("; ")`;

// One after the other, and the second also when the first one stops.
for (const [name, part] of Object.entries({ "first start": firstUse, update })) {
  try {
    if (existsSync(APP)) uninstall();
    await part();
  } catch (e) {
    checks.check(`the part "${name}" got to its end`, false, e.message);
    console.error(e);
    shootScreen(`${KIND}-99-stopped-${name.replace(" ", "-")}`);
  }
  for (const program of ["WebKitWebDriver", "typeward", "tauri-driver"]) spawnSync("pkill", ["-x", program]);
  await until(() => !appRuns(), 10_000);
}
checks.finish();
// The driver keeps its end of the pipes open.
process.exit();
