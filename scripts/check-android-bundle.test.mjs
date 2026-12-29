// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  PERMISSIONS,
  configProblems,
  libraryProblems,
  manifestProblems,
} from "./check-android-bundle.mjs";

const BUILD = { version: "0.2.0", code: 200_001 };

/** What `bundletool dump manifest` prints for a good bundle, shortened. */
const MANIFEST = `
<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:compileSdkVersion="37" android:versionCode="200001" android:versionName="0.2.0" package="com.typeward.app">
  <uses-sdk android:minSdkVersion="29" android:targetSdkVersion="36"/>
${PERMISSIONS.map((name) => `  <uses-permission android:name="${name}"/>`).join("\n")}
  <supports-screens android:largeScreens="true" android:normalScreens="false" android:requiresSmallestWidthDp="600" android:smallScreens="false" android:xlargeScreens="true"/>
  <permission android:name="com.typeward.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" android:protectionLevel="0x2"/>
  <application android:extractNativeLibs="true" android:label="@string/app_name" android:usesCleartextTraffic="false">
    <activity android:name="com.typeward.app.MainActivity"/>
  </application>
</manifest>`;

const problemsAfter = (from, to) => {
  expect(MANIFEST).toContain(from);
  return manifestProblems(MANIFEST.replace(from, to), BUILD);
};

describe("manifestProblems", () => {
  it("accepts the manifest of a good bundle", () => {
    expect(manifestProblems(MANIFEST, BUILD)).toEqual([]);
  });

  it.each([
    ["another package", 'package="com.typeward.app"', 'package="com.typeward.app.debug"'],
    ["another version code", 'versionCode="200001"', 'versionCode="2000"'],
    ["another version", 'versionName="0.2.0"', 'versionName="0.1.1"'],
    ["another target", 'targetSdkVersion="36"', 'targetSdkVersion="35"'],
    ["phones", 'normalScreens="false"', 'normalScreens="true"'],
    ["small windows", ' android:requiresSmallestWidthDp="600"', ""],
    ["packed libraries", 'extractNativeLibs="true"', 'extractNativeLibs="false"'],
    ["cleartext", 'usesCleartextTraffic="false"', 'usesCleartextTraffic="true"'],
    ["a debug build", "<application", '<application android:debuggable="true"'],
    ["a test build", "<application", '<application android:testOnly="true"'],
    ["a service", "</application>", '<service android:name="com.example.Work"/></application>'],
    [
      "a missing permission",
      '<uses-permission android:name="android.permission.INTERNET"/>',
      "",
    ],
  ])("refuses %s", (_, from, to) => {
    expect(problemsAfter(from, to)).toHaveLength(1);
  });

  it.each(["uses-permission", "uses-permission-sdk-23"])("refuses one more %s", (element) => {
    const extra = `<${element} android:name="android.permission.CAMERA"/><application`;
    expect(problemsAfter("<application", extra)).toEqual([
      "the app asks for the permission android.permission.CAMERA, which is not on the list",
    ]);
  });
});

describe("configProblems", () => {
  it("accepts libraries that are unpacked at the installation", () => {
    const uncompressNativeLibraries = { alignment: "PAGE_ALIGNMENT_16K" };
    expect(configProblems({ optimizations: { uncompressNativeLibraries } })).toEqual([]);
  });

  it("refuses libraries that stay in the APK", () => {
    const optimizations = { uncompressNativeLibraries: { enabled: true } };
    expect(configProblems({ optimizations })).toHaveLength(1);
    expect(configProblems({})).toHaveLength(1);
  });
});

describe("libraryProblems", () => {
  /** An ELF file with nothing but headers: its parts as [type, alignment], its sections as types. */
  function elf(parts, sections = [1, 3]) {
    const start = 64 + 56 * parts.length;
    const bytes = Buffer.alloc(start + 64 * sections.length);
    bytes.write("\x7fELF\x02\x01", "latin1");
    bytes.writeBigUInt64LE(64n, 0x20);
    bytes.writeUInt16LE(56, 0x36);
    bytes.writeUInt16LE(parts.length, 0x38);
    parts.forEach(([type, alignment], i) => {
      bytes.writeUInt32LE(type, 64 + 56 * i);
      bytes.writeBigUInt64LE(BigInt(alignment), 64 + 56 * i + 0x30);
    });
    bytes.writeBigUInt64LE(BigInt(start), 0x28);
    bytes.writeUInt16LE(64, 0x3a);
    bytes.writeUInt16LE(sections.length, 0x3c);
    sections.forEach((type, i) => bytes.writeUInt32LE(type, start + 64 * i + 4));
    return bytes;
  }

  it("accepts pages of 16 KB and more, and looks only at what is loaded", () => {
    expect(libraryProblems("a.so", elf([[6, 8], [1, 0x4000], [1, 0x10000]]))).toEqual([]);
  });

  it("refuses a library with a part for smaller pages", () => {
    expect(libraryProblems("a.so", elf([[1, 0x4000], [1, 0x1000]]))).toEqual([
      "a.so is made for pages of 4096 bytes",
    ]);
  });

  it("refuses a library with its symbols", () => {
    expect(libraryProblems("a.so", elf([[1, 0x4000]], [1, 2]))).toHaveLength(1);
  });

  it("does not take another file for a library", () => {
    expect(libraryProblems("a.so", Buffer.alloc(200))).toEqual(["a.so is not a 64-bit library"]);
  });
});
