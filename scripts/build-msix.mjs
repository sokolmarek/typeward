// Puts a release build into a package for the Microsoft Store (MSIX). Windows
// only: makepri, makeappx and signtool belong to the Windows SDK.
//
//   npm run tauri build -- --no-bundle
//   npm run build:msix                                    package for this PC
//   npm run build:msix -- --arch arm64 --program <exe>    package of a program from elsewhere
//   npm run build:msix -- --bundle <folder>               one bundle of the packages in a folder
//
// Partner Center shows the three identity values. Without them the package has
// values for tests, which the Store refuses:
//   --identity-name   or  MSIX_IDENTITY_NAME
//   --publisher       or  MSIX_PUBLISHER
//   --publisher-name  or  MSIX_PUBLISHER_NAME
//
// The Store signs what it publishes, so nothing is signed here unless
// --certificate names a .pfx file, with its password in MSIX_CERTIFICATE_PASSWORD.
// Its subject has to be the publisher.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { LANGUAGES } from "../src/i18n/languages.ts";
import {
  checkProgram,
  fillManifest,
  packageLanguages,
  packageVersion,
  readProgram,
} from "./build-msix.lib.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauri = join(repo, "src-tauri");
const config = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(tauri, "target"));

function sdkTool(name) {
  const kits = join(process.env["ProgramFiles(x86)"] ?? "", "Windows Kits", "10", "bin");
  const versions = existsSync(kits) ? readdirSync(kits).filter((v) => /^10\.[\d.]+$/.test(v)) : [];
  const newestFirst = versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const tool = newestFirst
    .flatMap((v) => [process.arch, "x64"].map((arch) => join(kits, v, arch, name)))
    .find(existsSync);
  if (!tool) throw new Error(`${name} is missing. Install the Windows SDK.`);
  return tool;
}

function run(name, args) {
  const { status, error, stdout, stderr } = spawnSync(sdkTool(name), args);
  if (status === 0) return;
  // makepri answers in UTF-16, the others do not.
  const said = Buffer.concat([stdout ?? Buffer.of(), stderr ?? Buffer.of()]);
  const text = said.toString(said.includes(0) ? "utf16le" : "utf8");
  throw new Error(`${name} failed (${error?.message ?? status}):\n${text}`);
}

function sign(file, certificate) {
  if (!certificate) return;
  const password = process.env.MSIX_CERTIFICATE_PASSWORD;
  run("signtool.exe", [
    ...["sign", "/fd", "SHA256", "/f", resolve(certificate)],
    ...(password ? ["/p", password] : []),
    file,
  ]);
}

function stage(folder, { arch, program, identity }) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });

  const put = (from, to) => cpSync(from, join(folder, to), { recursive: true });
  const putProgram = (from, to, version) => {
    checkProgram(basename(from), readProgram(readFileSync(from)), { arch, version });
    put(from, to);
  };
  put(join(repo, "design_files", "icon-kit", "windows", "msix"), "Assets");
  const manifest = readFileSync(join(tauri, "msix", "AppxManifest.xml"), "utf8");
  writeFileSync(
    join(folder, "AppxManifest.xml"),
    fillManifest(manifest, {
      ...identity,
      version: config.version,
      arch,
      languages: packageLanguages(LANGUAGES),
    }),
  );
  // The index has every file that is here, and only the pictures belong into it,
  // so it is made before the rest comes.
  run("makepri.exe", [
    ...["new", "/o", "/pr", folder, "/cf", join(tauri, "msix", "priconfig.xml")],
    ...["/mn", join(folder, "AppxManifest.xml"), "/of", join(folder, "resources.pri")],
  ]);

  putProgram(program, "typeward.exe", config.version);
  // There is no Tectonic for Windows on ARM.
  if (arch === "x64") {
    putProgram(join(tauri, "binaries", "tectonic-x86_64-pc-windows-msvc.exe"), "tectonic.exe");
  }

  // The app looks for its resources beside itself, under the paths that they
  // have in the repository, as in the installer.
  for (const file of globSync([...config.bundle.resources, "resources/licenses/*"], { cwd: tauri })) {
    if (statSync(join(tauri, file)).isFile()) put(join(tauri, file), file);
  }
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) {
    put(join(repo, file), join("resources", "licenses", file));
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      arch: { type: "string", default: process.arch },
      program: { type: "string", default: join(target, "release", "typeward.exe") },
      out: { type: "string", default: join(target, "msix") },
      bundle: { type: "string" },
      certificate: { type: "string" },
      "identity-name": { type: "string", default: process.env.MSIX_IDENTITY_NAME || "Typeward.Dev" },
      publisher: { type: "string", default: process.env.MSIX_PUBLISHER || "CN=Typeward Dev" },
      "publisher-name": {
        type: "string",
        default: process.env.MSIX_PUBLISHER_NAME || "Typeward Dev",
      },
    },
  });
  if (process.platform !== "win32") throw new Error("Packages can only be built on Windows.");

  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const version = packageVersion(config.version);

  if (values.bundle) {
    const packages = readdirSync(values.bundle).filter(
      (f) => f.startsWith(`Typeward_${version}_`) && f.endsWith(".msix"),
    );
    if (packages.length === 0) throw new Error(`No package of version ${version} in ${values.bundle}.`);
    const list = join(out, "bundle-files.txt");
    const lines = packages.map((f) => `"${resolve(values.bundle, f)}" "${f}"`);
    writeFileSync(list, `[Files]\r\n${lines.join("\r\n")}\r\n`);
    const file = join(out, `Typeward_${version}.msixbundle`);
    run("makeappx.exe", ["bundle", "/o", "/bv", version, "/f", list, "/p", file]);
    rmSync(list);
    sign(file, values.certificate);
    console.log(`${file}\ncontains ${packages.join(" and ")}`);
    return;
  }

  const { arch } = values;
  if (arch !== "x64" && arch !== "arm64") throw new Error("--arch is x64 or arm64.");
  const folder = join(out, arch);
  stage(folder, {
    arch,
    program: resolve(values.program),
    identity: {
      name: values["identity-name"],
      publisher: values.publisher,
      publisherName: values["publisher-name"],
    },
  });
  const file = join(out, `Typeward_${version}_${arch}.msix`);
  run("makeappx.exe", ["pack", "/o", "/d", folder, "/p", file]);
  sign(file, values.certificate);
  console.log(`${file}\nfor ${values["identity-name"]}, ${values.publisher}`);
}

try {
  main();
} catch (error) {
  console.error(`build-msix: ${error.message}`);
  process.exit(1);
}
