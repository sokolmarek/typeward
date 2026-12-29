// Uses the app the way a person does: finds a control by its name, clicks where
// it is, types with the keyboard. `page` is a way into the webview, either CDP
// (cdp-page.mjs) or WebDriver (webdriver-page.mjs).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sleep, until } from "./lib.mjs";
import { INK_OF_A_LINE } from "./png.mjs";

/** An expression for the middle of the control with one of these names, or null. */
const controlAt = (names, within = "document") => `(() => {
  const wanted = ${JSON.stringify(names)};
  const nameOf = (e) => (e.getAttribute("aria-label") || e.innerText || "").replace(/\\s+/g, " ").trim();
  const root = ${within};
  if (!root) return null;
  const hit = [...root.querySelectorAll("button,[role=button],[role=radio],label,a")]
    .filter((e) => e.getBoundingClientRect().width > 0 && !e.disabled)
    .filter((e) => wanted.some((want) => nameOf(e) === want || nameOf(e).startsWith(want + " ")))
    .sort((a, b) => nameOf(a).length - nameOf(b).length)[0];
  if (!hit) return null;
  hit.scrollIntoView({ block: "nearest" });
  const r = hit.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`;

const DIALOG = `document.querySelector("[role=dialog]")`;

export async function press(page, names, { within, timeoutMs = 15_000 } = {}) {
  const at = await until(() => page.evaluate(controlAt([names].flat(), within)), timeoutMs);
  if (!at) throw new Error(`no control named "${names}"; the page says: ${await textOf(page)}`);
  await page.clickAt(at.x, at.y);
}

export const textOf = async (page, limit = 500) =>
  (await page.evaluate(`document.body.innerText.replace(/\\s+/g, " ").slice(0, ${limit})`)) ?? "";

export const says = (page, text) => page.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);

export async function waitUntilSays(page, text, timeoutMs = 20_000) {
  if (!(await until(() => says(page, text), timeoutMs))) {
    throw new Error(`the page never said "${text}"; it says: ${await textOf(page)}`);
  }
}

export const path = (page) => page.evaluate("location.pathname");

/** The first-run screen, up to the library. Resolves to what it said about engines. */
export async function finishFirstRun(page) {
  await waitUntilSays(page, "Welcome to Typeward", 60_000);
  const verdict = await until(
    () =>
      page.evaluate(`(() => {
        const text = document.querySelector("[role=status]")?.innerText ?? "";
        return /^Ready/.test(text) ? text : null;
      })()`),
    60_000,
  );
  return { verdict, leave: () => leaveFirstRun(page) };
}

async function leaveFirstRun(page) {
  await press(page, "Go to the library");
  if (!(await until(async () => (await path(page)) === "/projects", 15_000))) {
    throw new Error("the first-run screen did not close");
  }
}

/** The folder that the app makes for a project of this name. */
export const folderOf = (name) => name.replace(/[^\p{L}\p{N}_-]/gu, "-");

export async function createProject(page, name, format) {
  await press(page, "New project");
  if (!(await until(() => page.evaluate(`!!document.querySelector("[role=dialog] input")`), 10_000))) {
    throw new Error("the dialog for a new project did not open");
  }
  await press(page, format, { within: DIALOG });
  const field = await page.evaluate(`(() => {
    const r = document.querySelector("[role=dialog] input:not([type=radio]):not([type=date])").getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  await page.clickAt(field.x, field.y);
  await page.type(name);
  await press(page, "Create", { within: DIALOG });
  await waitForEditor(page);
}

export async function waitForEditor(page) {
  if (!(await until(() => page.evaluate(`!!document.querySelector(".cm-content")`), 20_000))) {
    throw new Error(`no editor appeared; the page says: ${await textOf(page)}`);
  }
}

/** Opens a project from the library by a click on its card. */
export async function openProject(page, name) {
  const at = await until(
    () =>
      page.evaluate(`(() => {
        const card = [...document.querySelectorAll("[role=button],button")]
          .filter((e) => e.getBoundingClientRect().width > 120 && e.innerText.includes(${JSON.stringify(name)}))
          .sort((a, b) => a.innerText.length - b.innerText.length)[0];
        if (!card) return null;
        card.scrollIntoView({ block: "nearest" });
        const r = card.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 3), y: Math.round(r.y + r.height / 2) };
      })()`),
    15_000,
  );
  if (!at) throw new Error(`the library has no project "${name}"; it says: ${await textOf(page)}`);
  await page.clickAt(at.x, at.y);
  await waitForEditor(page);
  // The tooltip of the card is a window of its own, and would stay over the editor.
  await page.pointAt(2, 2);
}

export async function goToLibrary(page) {
  await page.evaluate(`location.assign("/projects")`);
  if (!(await until(async () => (await path(page)) === "/projects", 15_000))) throw new Error("the library did not open");
  await waitUntilSays(page, "New project");
}

/** Puts the text on a line of its own after the line that contains `after`. */
export async function typeAfter(page, after, text) {
  const at = await until(
    () =>
      page.evaluate(`(() => {
        const line = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes(${JSON.stringify(after)}));
        if (!line) return null;
        const r = line.getBoundingClientRect();
        return { x: Math.round(r.x + 40), y: Math.round(r.y + r.height / 2) };
      })()`),
    10_000,
  );
  if (!at) throw new Error(`the editor shows no line with "${after}"`);
  await page.clickAt(at.x, at.y);
  await page.key("End");
  await page.key("Enter");
  await page.type(text);
}

/** Saves with the keyboard and waits for the text to be on disk. */
export async function save(page, file, text) {
  await page.key("s", { mod: true });
  return until(() => holds(file, text), 5000, 50);
}
export const holds = (file, text) => existsSync(file) && readFileSync(file, "utf8").includes(text);

const RESULT = `(() => {
  const label = [...document.querySelectorAll("button[aria-label]")]
    .map((e) => e.getAttribute("aria-label")).find((l) => /Show the build log$/.test(l));
  return label ?? null;
})()`;

/** Compiles with the button above the preview. Resolves to what the status bar says. */
export async function compile(page, timeoutMs) {
  // Saving compiles a Typst document already, and the buttons move with its PDF.
  await sleep(2000);
  // The first name is for a project without a PDF.
  await press(page, ["Compile", "Recompile"]);
  // A result of the build before is still there for a moment.
  await until(() => says(page, "Compiling…"), 3000, 50);
  const result = await until(
    async () => ((await says(page, "Compiling…")) ? null : page.evaluate(RESULT)),
    timeoutMs,
  );
  return result ?? `nothing after ${timeoutMs / 1000} s; the page says: ${await textOf(page)}`;
}

/**
 * Pixels on the first page of the preview that are not white. An empty page has
 * none. Small text is nowhere black, and lighter in one WebKitGTK than in another.
 */
export const previewInk = (page) =>
  page.evaluate(`(() => {
    const canvas = document.querySelector("[data-page='1'] canvas");
    if (!canvas?.width) return 0;
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && data[i] < 200) ink++;
    return ink;
  })()`);

/**
 * Where the editor and the preview are in a picture of the page. With a PDF to
 * show, the preview has to show a page of it, see describeShot.
 */
export const areasOf = (page, { pdf }) =>
  page.evaluate(`(() => {
    const box = (e) => {
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: r.x * devicePixelRatio, y: r.y * devicePixelRatio, w: r.width * devicePixelRatio, h: r.height * devicePixelRatio };
    };
    // A file in another tab keeps its editor, without a size. In place of the
    // pages there can be the build log.
    const editor = [...document.querySelectorAll(".cm-scroller")].find((e) => e.offsetWidth);
    return { editor: box(editor), ${pdf ? "page" : "preview"}: box(document.querySelector("[aria-label='PDF pages']")?.parentElement) };
  })()`);

/** What is wrong with a compiled project, or "" when a real PDF is there and shown. */
export async function pdfTrouble(page, projectDir) {
  const pdf = join(projectDir, "main.pdf");
  if (!existsSync(pdf)) return "there is no main.pdf";
  const bytes = readFileSync(pdf);
  if (bytes.toString("latin1", 0, 5) !== "%PDF-") return "main.pdf is no PDF";
  if (bytes.length < 3000) return `main.pdf has only ${bytes.length} bytes`;
  const ink = await until(async () => ((await previewInk(page)) > INK_OF_A_LINE ? true : null), 20_000);
  return ink ? "" : "the preview stays empty";
}
