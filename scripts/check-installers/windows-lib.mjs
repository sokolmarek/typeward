// What the checks on Windows share: PowerShell, the processes of the app, the
// debugger of its webview, and pictures of its window.

import { spawnSync } from "node:child_process";
import { run, sleep, until } from "./lib.mjs";

export function onlyOnThrowawayMachines() {
  if (process.env.GITHUB_ACTIONS === "true") return;
  console.error("This installs, updates and uninstalls Typeward and deletes its data. It runs on GitHub's machines only.");
  process.exit(2);
}

// Only what really stops a script counts: without the last line, a process that
// was looked for and not found would as well.
export const powershell = (script) =>
  run(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `$ErrorActionPreference = 'Stop'\n${script}\nexit 0`],
    { quiet: true },
  ).stdout.trim();
export const json = (script) => {
  const text = powershell(`@(${script}) | ConvertTo-Json -Depth 3 -Compress`);
  const value = text ? JSON.parse(text) : [];
  return Array.isArray(value) ? value : [value];
};

/** Whether a program of this name runs. PowerShell takes half a minute to say so on the ARM machines. */
export const runs = (name) =>
  run("tasklist", ["/FI", `IMAGENAME eq ${name}`, "/FO", "CSV", "/NH"], { quiet: true }).stdout.includes(`"${name}"`);

/** The app itself. The built-in Typst compiler is the same program with an argument. */
export const running = () =>
  json(
    `Get-CimInstance Win32_Process -Filter "Name='typeward.exe'" | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; path = $_.ExecutablePath; command = $_.CommandLine; started = $_.CreationDate.ToUniversalTime().ToString('o') } }`,
  ).filter((p) => !/worker/i.test(p.command ?? ""));

/**
 * The account of a hosted machine has all rights, and in such a process WebView2
 * does not listen to the environment variable that verify-release.mjs sets. It
 * reads this policy instead, also when the installer starts the app.
 */
export function openDebugger(port) {
  const key = "HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments";
  run("reg", ["add", key, "/v", "typeward.exe", "/d", `--remote-debugging-port=${port}`, "/f"]);
}

/** The app wants 1440 by 900. Only the server images have this command. */
export function enlargeScreen() {
  powershell("if (Get-Command Set-DisplayResolution -ErrorAction SilentlyContinue) { Set-DisplayResolution -Width 1920 -Height 1080 -Force }");
}

export async function stopApp() {
  // Without /F it is the same as the button of the window.
  spawnSync("taskkill", ["/IM", "typeward.exe"]);
  if (!(await until(() => !runs("typeward.exe"), 8000))) spawnSync("taskkill", ["/F", "/T", "/IM", "typeward.exe"]);
  await until(() => !runs("typeward.exe"), 8000);
  // The webview lets go of its folder a moment later.
  await sleep(1500);
}

/**
 * What the system draws for the window, which the debugger cannot tell. Asked
 * for the window and not for the screen, because on the ARM machines the Start
 * menu and a console of the runner lie on top. The wait for the window is in
 * here, because starting PowerShell is the slow part.
 */
export function shootWindow(file) {
  powershell(`
    Add-Type -AssemblyName System.Drawing
    Add-Type -Namespace Win -Name Api -MemberDefinition '
      [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
      [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
      [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
      public struct Rect { public int L, T, R, B; }'
    [void][Win.Api]::SetProcessDPIAware()
    foreach ($try in 1..60) {
      $p = Get-Process typeward -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
      if ($p) { break }
      Start-Sleep -Milliseconds 500
    }
    if (-not $p) { exit 0 }
    Start-Sleep -Seconds 5
    $r = New-Object Win.Api+Rect
    [void][Win.Api]::GetWindowRect($p.MainWindowHandle, [ref]$r)
    $image = New-Object System.Drawing.Bitmap (($r.R - $r.L), ($r.B - $r.T))
    $canvas = [System.Drawing.Graphics]::FromImage($image)
    $dc = $canvas.GetHdc()
    # 2: with what the graphics card draws, which is all of a webview.
    [void][Win.Api]::PrintWindow($p.MainWindowHandle, $dc, 2)
    $canvas.ReleaseHdc($dc)
    $image.Save('${file}')`);
  return file;
}
