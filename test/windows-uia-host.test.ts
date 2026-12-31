import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { ResidentUiaHost, residentUiaHost, type UiaRequest } from "../src/core/windows-uia-host.ts";
import { ToolRegistry } from "../src/core/tool-runtime.ts";
import { resolveWindowsSystemExecutable } from "../src/shared/windows-system.ts";

const script = join(import.meta.dir, "..", "skills", "computer-use", "scripts", "resident-uia.ps1");
const computerSkillDir = join(import.meta.dir, "..", "skills", "computer-use");
const WINDOWS_POWERSHELL = process.platform === "win32"
  ? resolveWindowsSystemExecutable(join("WindowsPowerShell", "v1.0", "powershell.exe"))
  : null;

async function spawnWpfFixture(source: string) {
  if (!WINDOWS_POWERSHELL) throw new Error("trusted Windows PowerShell is unavailable");
  for (let attempt = 1; ; attempt++) {
    try {
      // `source` is a test-owned argument passed directly to CreateProcess (no shell interpolation).
      // Avoid PowerShell -EncodedCommand here: Defender/ASR can reject encoded WPF fixtures with
      // EPERM even though the canonical System32 binary is healthy, making the UIA gate host-policy
      // dependent. Bun owns Windows argv quoting, so the plain command remains exact and inspectable.
      return Bun.spawn([WINDOWS_POWERSHELL, "-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", source], {
        cwd: dirname(WINDOWS_POWERSHELL), stdout: "ignore", stderr: "ignore",
      });
    } catch (error) {
      // A heavily loaded Windows desktop may transiently refuse process creation even for the
      // canonical System32 binary. Bound the fixture retry; every other error still fails at once.
      // SAFETY: test-built fixture; the asserted shape is exactly what this test constructs.
      if ((error as NodeJS.ErrnoException).code !== "EPERM" || attempt >= 31) throw error;
      await Bun.sleep(1_000);
    }
  }
}

function wireBundledComputerSupport(tools: ToolRegistry): ToolRegistry {
  tools.loadSkill = (name) => name === "computer-use" ? { body: "", dir: computerSkillDir } : null;
  return tools;
}

async function stopWpfFixture(form: ReturnType<typeof Bun.spawn>): Promise<void> {
  form.kill();
  const exited = await Promise.race([form.exited, Bun.sleep(5_000).then(() => null)]);
  expect(exited).not.toBeNull();
}

test("resident OCR bounds async waits, disposes captures, and refuses stale marks", () => {
  const source = readFileSync(script, "utf8");
  expect(source).toContain("function Wait-Winrt");
  expect(source).toContain("$t.Wait($timeoutMs)");
  expect(source).toContain("$t.Dispose()");
  expect(source).toContain("$sb.Dispose()");
  expect(source).toContain("$ras.Dispose()");
  expect(source).toContain("CapturedAt");
  expect(source).toContain("GetForegroundWindow");
  expect(source).toContain("OCR target moved or resized");
  expect(source).toContain("OCR content changed or became ambiguous");
  expect(source).toContain("[void](Invoke-Ocr $root)");
  expect(source).toContain("# Marks are one-use capabilities.");
});

test("queued request waits for teardown published between microtasks", async () => {
  const host = new ResidentUiaHost(script);
  // Test-only reflection replaces the I/O edge and one pending barrier; no process is spawned.
  let started = 0;
  expect(Reflect.set(host, "requestNow", async () => { started++; return { id: 1, ok: true }; })).toBe(true);
  let release!: () => void;
  const heldTeardown = new Promise<void>((resolve) => { release = resolve; });
  const request = host.request({ action: "ping" });
  queueMicrotask(() => { Reflect.set(host, "teardown", heldTeardown); });
  await Promise.resolve();
  await Promise.resolve();
  expect(started).toBe(0);
  release();
  expect((await request).ok).toBe(true);
  expect(started).toBe(1);
});

async function waitForUiaText(read: () => Promise<string>, needle: string, timeoutMs = 25_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (last.includes(needle)) return last;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(100);
  }
  throw new Error(`UIA did not expose ${JSON.stringify(needle)} within ${timeoutMs}ms${lastError ? `; last error: ${lastError}` : last ? `; last output: ${last}` : ""}`);
}

/** A WPF control can appear in one UIA snapshot before its ValuePattern is ready. Repeating an exact
 * set-value is idempotent, so wait for the verified bridge response without weakening the assertion. */
async function waitForVerifiedSetValue(host: ResidentUiaHost, request: UiaRequest, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    try {
      const response = await host.request(request, Math.max(1_000, Math.min(5_000, remaining)));
      last = response.error ?? response.output ?? "empty UIA response";
      if (response.ok && response.output?.includes("set+VERIFIED")) return response.output;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(100);
  }
  throw new Error(`UIA setvalue was not verified within ${timeoutMs}ms; last response: ${last}`);
}

test("resident UIA host reuses one PowerShell process and restarts after disposal", async () => {
  if (process.platform !== "win32") return;
  const host = new ResidentUiaHost(script);
  try {
    const first = await host.request({ action: "ping" });
    const second = await host.request({ action: "ping" });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.pid).toBe(second.pid);

    await host.dispose();
    const restarted = await host.request({ action: "ping" });
    expect(restarted.ok).toBe(true);
    expect(restarted.pid).not.toBe(first.pid);
  } finally {
    await host.dispose();
  }
}, 30_000); // two cold PowerShell starts can exceed 15s under the full Windows CI suite

test("resident host handles waits without spawning another PowerShell process", async () => {
  if (process.platform !== "win32") return;
  const host = new ResidentUiaHost(script);
  try {
    const ready = await host.request({ action: "ping" });
    const waited = await host.request({ action: "wait", durationMs: 1 });
    expect(waited.ok).toBe(true);
    expect(waited.output).toContain("waited 1 ms");
    expect(waited.pid).toBe(ready.pid);
  } finally {
    await host.dispose();
  }
}, 15_000);

test("a resident wait can be interrupted and the host recovers", async () => {
  if (process.platform !== "win32") return;
  const host = new ResidentUiaHost(script);
  const abort = new AbortController();
  try {
    const before = await host.request({ action: "ping" });
    const waiting = host.request({ action: "wait", durationMs: 10_000 }, 15_000, abort.signal);
    await Bun.sleep(50);
    const abortStartedAt = performance.now();
    abort.abort();
    expect(performance.now() - abortStartedAt).toBeLessThan(1_000);
    await expect(waiting)
      .rejects.toThrow("interrupted");
    expect(performance.now() - abortStartedAt).toBeLessThan(1_000);
    const after = await host.request({ action: "ping" });
    expect(after.ok).toBe(true);
    expect(after.pid).not.toBe(before.pid);
  } finally {
    await host.dispose();
  }
}, 30_000); // two cold PowerShell starts and two bounded process-tree teardowns

test("resident host captures consecutive frames and keeps delta state in one process", async () => {
  if (process.platform !== "win32") return;
  const host = new ResidentUiaHost(script);
  const firstPath = join(tmpdir(), `neko_resident_capture_${process.pid}_1.gif`);
  const secondPath = join(tmpdir(), `neko_resident_capture_${process.pid}_2.gif`);
  try {
    const first = await host.request({ action: "screenshot", capturePath: firstPath, width: 320 });
    const second = await host.request({ action: "screenshot", capturePath: secondPath, width: 320 });
    expect(first.ok).toBe(true);
    expect(first.output).toContain("frame=1 delta=baseline");
    expect(second.ok).toBe(true);
    expect(second.output).toContain("frame=2 delta=");
    expect(second.pid).toBe(first.pid);
    expect(existsSync(firstPath) && statSync(firstPath).size > 0).toBe(true);
    expect(existsSync(secondPath) && statSync(secondPath).size > 0).toBe(true);
  } finally {
    await host.dispose();
    rmSync(firstPath, { force: true });
    rmSync(secondPath, { force: true });
  }
}, 15_000);

test("an idle resident host does not pin a short-lived Neko process", async () => {
  if (process.platform !== "win32") return;
  const moduleUrl = pathToFileURL(join(import.meta.dir, "..", "src", "core", "windows-uia-host.ts")).href;
  const code = `import { ResidentUiaHost } from ${JSON.stringify(moduleUrl)}; const h = new ResidentUiaHost(${JSON.stringify(script)}); await h.request({action:'ping'});`;
  const child = Bun.spawn([process.execPath, "-e", code], { stdout: "ignore", stderr: "pipe" });
  const exited = await Promise.race([child.exited, Bun.sleep(15_000).then(() => null)]);
  if (exited === null) child.kill();
  expect(exited).toBe(0);
}, 30_000);

test("resident UIA host reads a disposable WPF accessibility tree", async () => {
  if (process.platform !== "win32") return;
  const title = `Neko Resident UIA ${process.pid}`;
  const source = `
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$w=New-Object System.Windows.Window
$w.Title='${title}'; $w.Width=420; $w.Height=160
$p=New-Object System.Windows.Controls.StackPanel
$b=New-Object System.Windows.Controls.TextBox
[System.Windows.Automation.AutomationProperties]::SetName($b,'Resident probe input')
$c=New-Object System.Windows.Controls.CheckBox
$c.Content='Resident probe toggle'
$button=New-Object System.Windows.Controls.Button
$button.Content='Resident probe button'
$button.Add_Click({ $b.Text='Invoked' })
[void]$p.Children.Add($b); [void]$p.Children.Add($c); [void]$p.Children.Add($button)
$w.Content=$p
[void]$w.ShowDialog()
`;
  const form = await spawnWpfFixture(source);
  const host = new ResidentUiaHost(script);
  try {
    const output = await waitForUiaText(async () => {
      const response = await host.request({ action: "list", window: title }, 30_000);
      if (!response.ok) throw new Error(response.error ?? "UIA list failed");
      return response.output ?? "";
    }, "Resident probe input");
    expect(output).toContain("Resident probe input");
    const setOutput = await waitForVerifiedSetValue(host, { action: "setvalue", window: title, name: "Resident probe input", value: "Resident" });
    expect(setOutput).toContain("set+VERIFIED");
    expect((await host.request({ action: "get", window: title, name: "Resident probe input" })).output).toContain("Resident");
    expect((await host.request({ action: "toggle", window: title, name: "Resident probe toggle" })).output).toContain("toggled+VERIFIED");
    expect((await host.request({ action: "invoke", window: title, name: "Resident probe button" })).output).toContain("invoked");
    expect((await host.request({ action: "get", window: title, name: "Resident probe input" })).output).toContain("Invoked");
  } finally {
    await host.dispose();
    await stopWpfFixture(form);
  }
}, 90_000);

test("resident UIA watch returns only after readable state changes and settles", async () => {
  if (process.platform !== "win32") return;
  const title = `Neko Resident Watch ${process.pid}`;
  const source = `
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$w=New-Object System.Windows.Window
$w.Title='${title}'; $w.Width=420; $w.Height=180
$script:panel=New-Object System.Windows.Controls.StackPanel
$script:message=New-Object System.Windows.Controls.TextBlock
$script:message.Text='Repeated message'
$button=New-Object System.Windows.Controls.Button
$button.Content='Schedule inbound'
$button.Add_Click({
  $script:timer=New-Object System.Windows.Threading.DispatcherTimer
  # Invoke performs its own post-action UIA snapshot. Keep the fixture's async update
  # beyond that snapshot so watch, rather than invoke, observes the transition on slow CI.
  $script:timer.Interval=[TimeSpan]::FromMilliseconds(2500)
  $script:timer.Add_Tick({
    $duplicate=New-Object System.Windows.Controls.TextBlock
    $duplicate.Text='Repeated message'
    [void]$script:panel.Children.Insert(1,$duplicate)
    $script:timer.Stop()
  })
  $script:timer.Start()
})
[void]$script:panel.Children.Add($script:message); [void]$script:panel.Children.Add($button)
$w.Content=$script:panel
[void]$w.ShowDialog()
`;
  const form = await spawnWpfFixture(source);
  const host = residentUiaHost(script);
  const tools = wireBundledComputerSupport(new ToolRegistry(join(import.meta.dir, ".."), "auto", async () => true));
  try {
    await waitForUiaText(async () => {
      return String(await tools.execute("computer", { action: "read", window: title }));
    }, "Repeated message");
    expect(String(await tools.execute("computer", { action: "invoke", window: title, name: "Schedule inbound" }))).toContain("invoked");
    const watched = String(await tools.execute("computer", { action: "watch", window: title, duration_ms: 6_000, settle_ms: 200 }));
    expect(watched).toContain("WATCH changed");
    expect(watched).toContain("elapsed_ms=");
    expect(watched).toMatch(/detected_ms=\d+/);
    expect(watched).toMatch(/state=[a-f0-9]{12}/);
    expect(watched).toContain("Repeated message");
  } finally {
    await host.dispose();
    await stopWpfFixture(form);
  }
}, 90_000);

test("computer tool dispatches UIA reads through the resident host", async () => {
  if (process.platform !== "win32") return;
  const title = `Neko Resident Dispatch ${process.pid}`;
  const source = `
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$w=New-Object System.Windows.Window
$w.Title='${title}'; $w.Width=420; $w.Height=160
$b=New-Object System.Windows.Controls.TextBox
[System.Windows.Automation.AutomationProperties]::SetName($b,'Dispatch probe input')
$w.Content=$b
[void]$w.ShowDialog()
`;
  const form = await spawnWpfFixture(source);
  const tools = wireBundledComputerSupport(new ToolRegistry(join(import.meta.dir, ".."), "auto", async () => true));
  try {
    const output = await waitForUiaText(
      () => tools.execute("computer", { action: "list", window: title }).then(String),
      "Dispatch probe input",
    );
    expect(output).toContain("Dispatch probe input");
  } finally {
    await stopWpfFixture(form);
  }
}, 90_000);

test("resident UIA scripts guard non-finite rects, redact password boxes, mask sensitive captures, and support double-Esc stop", () => {
  const residentSource = readFileSync(script, "utf8");
  expect(residentSource).toContain("function Test-FiniteRect");
  expect(residentSource).toContain("function Format-SafeRect");
  expect(residentSource).toContain("Test-IsPasswordElement");
  expect(residentSource).toContain("NekoPrivacyMask");
  expect(residentSource).toContain("MaskSensitiveWindows");
  const overlaySource = readFileSync(join(computerSkillDir, "scripts", "overlay.ps1"), "utf8");
  expect(overlaySource).toContain("SetWindowsHookEx(13,");
  expect(overlaySource).toContain("vkCode==0x1B");
  const screenshotSource = readFileSync(join(computerSkillDir, "scripts", "screenshot.ps1"), "utf8");
  expect(screenshotSource).toContain("NekoShotMask");
});

test("resident UIA read handles Rect.Empty elements, returns TextBox content, and redacts PasswordBox values", async () => {
  if (process.platform !== "win32") return;
  const title = `Neko Resident ReadSafety ${process.pid}`;
  const secretToken = ["pw", "hidden", "fixture", String(process.pid)].join("-");
  const source = `
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
$w=New-Object System.Windows.Window
$w.Title='${title}'; $w.Width=420; $w.Height=200
$p=New-Object System.Windows.Controls.StackPanel
$hidden=New-Object System.Windows.Controls.TextBlock
$hidden.Text='Collapsed offscreen label'
$hidden.Visibility=[System.Windows.Visibility]::Collapsed
$box=New-Object System.Windows.Controls.TextBox
[System.Windows.Automation.AutomationProperties]::SetName($box,'Notes editor')
$box.Text='Readable WinUI document text'
$pw=New-Object System.Windows.Controls.PasswordBox
[System.Windows.Automation.AutomationProperties]::SetName($pw,'Secret passcode')
$pw.Password='${secretToken}'
[void]$p.Children.Add($hidden); [void]$p.Children.Add($box); [void]$p.Children.Add($pw)
$w.Content=$p
[void]$w.ShowDialog()
`;
  const form = await spawnWpfFixture(source);
  const host = new ResidentUiaHost(script);
  try {
    const readOut = await waitForUiaText(async () => {
      const response = await host.request({ action: "read", window: title }, 20_000);
      if (!response.ok) throw new Error(response.error ?? "UIA read failed");
      return response.output ?? "";
    }, "Readable WinUI document text");
    expect(readOut).toContain("Readable WinUI document text");
    expect(readOut).not.toContain(secretToken);

    const pwGet = await host.request({ action: "get", window: title, name: "Secret passcode" }, 15_000);
    expect(pwGet.ok).toBe(true);
    expect(pwGet.output).toContain("[redacted password field]");
    expect(pwGet.output).not.toContain(secretToken);
  } finally {
    await host.dispose();
    await stopWpfFixture(form);
  }
}, 90_000);
