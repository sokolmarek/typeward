// What the checks of all systems share: arguments, waiting, running programs,
// and the list of results that decides whether the job is green.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describeShot } from "./png.mjs";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}
export const flag = (name) => process.argv.includes(`--${name}`);

export function required(name) {
  const value = arg(name);
  if (!value) throw new Error(`--${name} is missing`);
  return value;
}

/** Asks until the answer is truthy. Resolves to the last answer, truthy or not. */
export async function until(ask, timeoutMs, everyMs = 500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answer = await ask();
    if (answer || Date.now() > deadline) return answer;
    await sleep(everyMs);
  }
}

/** Runs a program to its end and shows what it printed. */
export function run(program, args = [], options = {}) {
  const { quiet = false, mayFail = false, ...rest } = options;
  const done = spawnSync(program, args, { encoding: "utf8", maxBuffer: 1 << 28, ...rest });
  const output = `${done.stdout ?? ""}${done.stderr ?? ""}`;
  if (!quiet) console.log(`$ ${program} ${args.join(" ")}\n${output}`.trimEnd());
  if (done.error && !mayFail) throw done.error;
  if (done.status !== 0 && !mayFail) throw new Error(`${program} ended with ${done.status}: ${output.slice(-600)}`);
  return { code: done.status, output, stdout: done.stdout ?? "" };
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Every file below a folder with its hash, by its path with forward slashes. */
export function hashTree(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files[relative(root, path).replaceAll("\\", "/")] = sha256(path);
    }
  };
  if (existsSync(root)) walk(root);
  return files;
}

/** Up to `limit` paths below a folder, for the log. */
export function listTree(root, limit = 60) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (found.length >= limit) return;
      const path = join(dir, entry.name);
      found.push(entry.isDirectory() ? `${path}/` : `${path} (${statSync(path).size} bytes)`);
      if (entry.isDirectory()) walk(path);
    }
  };
  if (existsSync(root)) walk(root);
  return found;
}

export class Checks {
  results = [];

  constructor(title, shots) {
    this.title = title;
    this.shots = shots;
    mkdirSync(shots, { recursive: true });
  }

  check(name, pass, detail = "") {
    this.results.push({ name, pass: Boolean(pass), detail: String(detail) });
    console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  (${detail})`}`);
    return Boolean(pass);
  }

  /** Something worth reading that is neither right nor wrong. */
  note(name, detail) {
    this.results.push({ name, pass: null, detail: String(detail) });
    console.log(`  NOTE  ${name}  (${detail})`);
  }

  /**
   * A picture has to show something, also in each of the areas. A window that
   * stays empty is the failure that no exit code tells of.
   */
  picture(name, file, areas) {
    if (!existsSync(file)) return this.check(`picture: ${name}`, false, "was not taken");
    const { ok, detail } = describeShot(readFileSync(file), areas);
    return this.check(`picture: ${name}`, ok, detail);
  }

  /** Prints the summary and sets the exit code. */
  finish() {
    const failed = this.results.filter((r) => r.pass === false);
    const mark = (r) => (r.pass === null ? "note" : r.pass ? "pass" : "FAIL");
    const passed = this.results.filter((r) => r.pass).length;
    const verdict = failed.length ? `FAILED: ${failed.length} checks, ${passed} passed` : `OK: ${passed} checks passed`;
    console.log(`\n${this.title}\n${verdict}`);
    for (const r of failed) console.log(`  FAIL  ${r.name}  ${r.detail}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      const cell = (text) => text.replaceAll("|", "\\|").replaceAll("\n", " ").slice(0, 400);
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### ${this.title}\n\n${verdict}\n\n| | Check | Detail |\n| --- | --- | --- |\n${this.results
          .map((r) => `| ${mark(r)} | ${cell(r.name)} | ${cell(r.detail)} |`)
          .join("\n")}\n\n`,
      );
    }
    // Nothing checked is not a success either.
    process.exitCode = failed.length || !passed ? 1 : 0;
  }
}
