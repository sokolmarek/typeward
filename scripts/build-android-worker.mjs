// Builds the Typst engine as a program for Android and puts it where Gradle
// packs native libraries from. Android lets an app start only programs that it
// installed itself, and it installs files named lib*.so, so the program carries
// such a name. Runs before every Android build (src-tauri/tauri.android.conf.json).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TRIPLE = "aarch64-linux-android";
const ABI = "arm64-v8a";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "src-tauri");
const debug = process.env.TAURI_ENV_DEBUG === "true" || process.argv.includes("--debug");

const ndk = process.env.NDK_HOME ?? process.env.ANDROID_NDK_HOME;
if (!ndk || !existsSync(ndk)) {
  console.error("Set NDK_HOME to the folder of the Android NDK.");
  process.exit(1);
}
const prebuilt = "toolchains/llvm/prebuilt";
const host = readdirSync(join(ndk, prebuilt))[0];
// Spelled the way the Tauri CLI spells it, mixed slashes included: cargo
// compares these paths as text and rebuilds half the tree over a slash.
const bin = [ndk, `${prebuilt}/${host}`, "bin"].join(sep);
const windows = process.platform === "win32";
const tool = (name, suffix) => bin + sep + name + (windows ? suffix : "");

const { default: config } = await import("../src-tauri/tauri.android.conf.json", {
  with: { type: "json" },
});
const api = config.bundle.android.minSdkVersion;
const clang = tool(`${TRIPLE}${api}-clang`, ".cmd");
const { default: app } = await import("../src-tauri/tauri.conf.json", { with: { type: "json" } });
const java = `java/${app.identifier.replaceAll(".", "/")}`;
const generated = [tauriDir, "gen/android", "app/src/main", java, "generated"].join(sep);

const cargo = (args) =>
  execFileSync("cargo", args, {
    cwd: tauriDir,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "inherit"],
    env: {
      ...process.env,
      // The values the Tauri CLI sets for its own build of the app library, so
      // that the two share every compiled dependency.
      ANDROID_NATIVE_API_LEVEL: String(api),
      TARGET_AR: tool("llvm-ar", ".exe"),
      TARGET_CC: clang,
      TARGET_CXX: tool(`${TRIPLE}${api}-clang++`, ".cmd"),
      CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER: clang,
      CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS:
        "-Clink-arg=-landroid -Clink-arg=-llog -Clink-arg=-lOpenSLES",
      WRY_ANDROID_PACKAGE: app.identifier,
      WRY_ANDROID_LIBRARY: "typeward_lib",
      WRY_ANDROID_KOTLIN_FILES_OUT_DIR: generated,
    },
  });

const messages = cargo([
  "build",
  "--example",
  "typst_worker",
  "--target",
  TRIPLE,
  "--features",
  "tauri/custom-protocol",
  "--message-format",
  "json-render-diagnostics",
  ...(debug ? [] : ["--release"]),
]);
const program = messages
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map((line) => JSON.parse(line))
  .find((m) => m.reason === "compiler-artifact" && m.target.name === "typst_worker")?.executable;
if (!program) {
  console.error("cargo did not report the worker it built.");
  process.exit(1);
}

const libs = join(tauriDir, "gen", "android", "app", "src", "main", "jniLibs", ABI);
mkdirSync(libs, { recursive: true });
const packed = join(libs, "libtypst_worker.so");
copyFileSync(program, packed);
execFileSync(tool("llvm-strip", ".exe"), [packed]);
console.log(`Typst engine: ${packed}`);
