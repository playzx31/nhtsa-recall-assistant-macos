import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import type { ReynoldsConnectionStatus, ReynoldsRect, ReynoldsScreenProfile } from "../shared/contracts";
import { ReynoldsActionBudget } from "../shared/state-machine";
import type { ReynoldsAutomationElement } from "./auto-discovery";
import { REYNOLDS_NATIVE_HELPER_SCRIPT } from "./native-helper-script";

interface WindowInfo { Handle: number; Title: string; X: number; Y: number; Width: number; Height: number; Dpi: number }
interface NativeResponse { id: string; ok: boolean; result?: unknown; error?: string }

interface ForegroundVerification {
  activeHandle(): Promise<number>;
  requestForeground(): Promise<void>;
  wait(milliseconds: number): Promise<void>;
}

export async function acquireVerifiedForeground(
  expectedHandle: number,
  verification: ForegroundVerification,
  maximumChecks = 6,
): Promise<boolean> {
  if (maximumChecks < 1) return false;
  if (String(await verification.activeHandle()) === String(expectedHandle)) return true;

  // Windows can briefly leave the app itself in front after the user starts a run.
  // Re-activate only the already-discovered Reynolds window, then verify its exact
  // handle before permitting any mouse or keyboard input.
  await verification.requestForeground();
  for (let check = 0; check < maximumChecks; check += 1) {
    await verification.wait(check === 0 ? 90 : 70);
    if (String(await verification.activeHandle()) === String(expectedHandle)) return true;
  }
  return false;
}

export interface ReynoldsScreenDriver {
  testConnection(profile?: ReynoldsScreenProfile): Promise<ReynoldsConnectionStatus>;
  captureClient(profile?: ReynoldsScreenProfile): Promise<Buffer>;
  automationElements(profile?: ReynoldsScreenProfile): Promise<ReynoldsAutomationElement[]>;
  beginTransaction(profile: ReynoldsScreenProfile): Promise<void>;
  capture(profile: ReynoldsScreenProfile, region: ReynoldsRect): Promise<Buffer>;
  replaceVin(profile: ReynoldsScreenProfile, vin: string, budget: ReynoldsActionBudget): Promise<void>;
  readVinValue(profile: ReynoldsScreenProfile): Promise<string | undefined>;
  triggerSearch(profile: ReynoldsScreenProfile, budget: ReynoldsActionBudget, exceptional?: boolean): Promise<number>;
  finishPassiveTransaction(): void;
  dispose(): Promise<void>;
}

class PowerShellNativeHelper {
  private child?: ChildProcessWithoutNullStreams;
  private lines?: Interface;
  private nextId = 0;
  private helperDirectory?: string;
  private readonly pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();

  private start(): void {
    if (this.child && !this.child.killed) return;
    this.helperDirectory = mkdtempSync(path.join(tmpdir(), "nhtsa-reynolds-helper-"));
    const helperPath = path.join(this.helperDirectory, "screen-helper.ps1");
    writeFileSync(helperPath, REYNOLDS_NATIVE_HELPER_SCRIPT, { encoding: "utf8", flag: "wx" });
    this.child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helperPath], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => {
      let reply: NativeResponse;
      try { reply = JSON.parse(line) as NativeResponse; } catch { return; }
      const waiting = this.pending.get(reply.id);
      if (!waiting) return;
      this.pending.delete(reply.id); clearTimeout(waiting.timer);
      if (reply.ok) waiting.resolve(reply.result);
      else waiting.reject(new Error(reply.error || "The Windows screen helper reported an error."));
    });
    const fail = (reason: string) => {
      for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error(reason)); }
      this.pending.clear();
    };
    this.child.once("error", (error) => fail(`The Windows screen helper could not start: ${error.message}`));
    this.child.once("exit", (code) => {
      if (code !== 0) fail(`The Windows screen helper stopped unexpectedly (${code ?? "unknown"}).`);
      this.cleanupHelperDirectory();
    });
  }

  async invoke<T>(command: string, details: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    this.start();
    const id = `native-${++this.nextId}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`The Windows screen helper timed out while running ${command}.`)); }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ id, command, ...details })}\n`, (error) => {
        if (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
      });
    });
  }

  async dispose(): Promise<void> {
    if (!this.child || this.child.killed) return;
    await this.invoke("shutdown", {}, 2_000).catch(() => undefined);
    this.lines?.close();
    this.child.kill();
    this.child = undefined;
    this.cleanupHelperDirectory();
  }

  private cleanupHelperDirectory(): void {
    if (!this.helperDirectory) return;
    rmSync(this.helperDirectory, { recursive: true, force: true });
    this.helperDirectory = undefined;
  }
}

export class GuardedReynoldsScreenDriver implements ReynoldsScreenDriver {
  private readonly helper = new PowerShellNativeHelper();
  private current?: WindowInfo;
  private passive = false;

  async testConnection(profile?: ReynoldsScreenProfile): Promise<ReynoldsConnectionStatus> {
    if (process.platform !== "win32") return { supported: false, connected: false, message: "Reynolds Phone Lookup requires Windows and an open ERA-IGNITE session." };
    let selected: WindowInfo | undefined;
    for (let attempt = 0; attempt < 3 && !selected; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 180));
      const response = await this.helper.invoke<WindowInfo[] | WindowInfo>("windows");
      const windows = Array.isArray(response) ? response : response ? [response] : [];
      const candidates = windows.filter((item) => /ERA|IGNITE|REYNOLDS/i.test(item.Title));
      selected = profile
        ? candidates.find((item) => item.Title === profile.windowTitle) ?? candidates.find((item) => item.Title.includes(profile.windowTitle) || profile.windowTitle.includes(item.Title))
        : candidates[0];
    }
    if (!selected) return { supported: true, connected: false, message: "No open Reynolds ERA-IGNITE window was found. Log in and open Search Customers and Vehicles, then try again." };
    if (selected.Width <= 0 || selected.Height <= 0) {
      await this.helper.invoke("foreground", { handle: selected.Handle });
      await new Promise((resolve) => setTimeout(resolve, 250));
      const restored = await this.helper.invoke<WindowInfo | null>("window", { handle: selected.Handle });
      if (!restored || restored.Width <= 0 || restored.Height <= 0) return { supported: true, connected: false, message: "The Reynolds ERA-IGNITE window is minimized and could not be restored. Open it, then reconnect." };
      selected = restored;
    }
    this.current = selected;
    return { supported: true, connected: true, message: "Reynolds ERA-IGNITE window found. Locating the VIN field and Phone column automatically.", windowTitle: selected.Title, clientWidth: selected.Width, clientHeight: selected.Height, dpi: selected.Dpi };
  }

  async captureClient(profile?: ReynoldsScreenProfile): Promise<Buffer> {
    const window = profile ? await this.resolveWindow(profile) : await this.resolveCurrentWindow();
    await this.requireForeground(window);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const result = await this.helper.invoke<{ png: string }>("capture", { x: window.X, y: window.Y, width: window.Width, height: window.Height }, 20_000);
    return Buffer.from(result.png, "base64");
  }

  async automationElements(profile?: ReynoldsScreenProfile): Promise<ReynoldsAutomationElement[]> {
    const window = profile ? await this.resolveWindow(profile) : await this.resolveCurrentWindow();
    const response = await this.helper.invoke<Array<{ name?: string; automationId?: string; controlType?: string; className?: string; enabled?: boolean; keyboardFocusable?: boolean; x: number; y: number; width: number; height: number }>>("automation", { handle: window.Handle }, 20_000);
    return (Array.isArray(response) ? response : []).map((element) => ({
      name: element.name ?? "", automationId: element.automationId ?? "", controlType: element.controlType ?? "", className: element.className ?? "",
      enabled: Boolean(element.enabled), keyboardFocusable: Boolean(element.keyboardFocusable),
      rect: { x: element.x - window.X, y: element.y - window.Y, width: element.width, height: element.height },
    })).filter((element) => element.rect.x >= 0 && element.rect.y >= 0 && element.rect.width > 0 && element.rect.height > 0 && element.rect.x + element.rect.width <= window.Width && element.rect.y + element.rect.height <= window.Height);
  }

  async beginTransaction(profile: ReynoldsScreenProfile): Promise<void> {
    const window = await this.resolveWindow(profile);
    await this.helper.invoke("foreground", { handle: window.Handle });
    await new Promise((resolve) => setTimeout(resolve, 180));
    await this.requireForeground(window);
    this.passive = false;
  }

  async capture(profile: ReynoldsScreenProfile, region: ReynoldsRect): Promise<Buffer> {
    const window = await this.resolveWindow(profile);
    this.assertRegion(region, window);
    const result = await this.helper.invoke<{ png: string }>("capture", { x: window.X + region.x, y: window.Y + region.y, width: region.width, height: region.height }, 20_000);
    return Buffer.from(result.png, "base64");
  }

  async replaceVin(profile: ReynoldsScreenProfile, vin: string, budget: ReynoldsActionBudget): Promise<void> {
    if (this.passive) throw new Error("Reynolds input is blocked while a searched result is being classified.");
    const window = await this.resolveWindow(profile);
    this.assertRegion(profile.vinInputRegion, window);
    await this.requireForeground(window);
    budget.assertClickTarget("vin"); budget.recordInput("focus-vin");
    if (profile.vinClickPoint.x < profile.vinInputRegion.x || profile.vinClickPoint.x > profile.vinInputRegion.x + profile.vinInputRegion.width || profile.vinClickPoint.y < profile.vinInputRegion.y || profile.vinClickPoint.y > profile.vinInputRegion.y + profile.vinInputRegion.height) throw new Error("The automatically located VIN focus point is outside the verified VIN field region.");
    const x = window.X + Math.round(profile.vinClickPoint.x);
    const y = window.Y + Math.round(profile.vinClickPoint.y);
    await this.helper.invoke("click", { x, y });
    await this.requireForeground(window);
    await new Promise((resolve) => setTimeout(resolve, 120));
    budget.recordInput("select-vin"); await this.helper.invoke("selectAll");
    await new Promise((resolve) => setTimeout(resolve, 90));
    budget.recordInput("type-vin"); await this.helper.invoke("typeText", { text: vin });
    await new Promise((resolve) => setTimeout(resolve, 220));
  }

  async readVinValue(profile: ReynoldsScreenProfile): Promise<string | undefined> {
    const window = await this.resolveWindow(profile);
    await this.requireForeground(window);
    const response = await this.helper.invoke<{ value?: string | null; supported?: boolean }>("automationValue", {
      x: window.X + Math.round(profile.vinClickPoint.x),
      y: window.Y + Math.round(profile.vinClickPoint.y),
    });
    if (!response?.supported || typeof response.value !== "string") return undefined;
    const normalized = response.value.replace(/\s+/g, "").trim().toUpperCase();
    return normalized || undefined;
  }

  async triggerSearch(profile: ReynoldsScreenProfile, budget: ReynoldsActionBudget, exceptional = false): Promise<number> {
    const window = await this.resolveWindow(profile);
    await this.requireForeground(window);
    const count = budget.recordSearch(exceptional);
    await this.helper.invoke("f5");
    this.passive = true;
    return count;
  }

  finishPassiveTransaction(): void { this.passive = false; }
  dispose(): Promise<void> { return this.helper.dispose(); }

  private async resolveCurrentWindow(): Promise<WindowInfo> {
    if (!this.current) {
      const connection = await this.testConnection();
      if (!connection.connected || !this.current) throw new Error(connection.message);
    }
    return this.current;
  }

  private async resolveWindow(profile: ReynoldsScreenProfile): Promise<WindowInfo> {
    const connection = await this.testConnection(profile);
    if (!connection.connected || !this.current) throw new Error(connection.message);
    const widthDifference = Math.abs(this.current.Width - profile.clientWidth) / profile.clientWidth;
    const heightDifference = Math.abs(this.current.Height - profile.clientHeight) / profile.clientHeight;
    const dpiDifference = Math.abs(this.current.Dpi - profile.dpi);
    if (widthDifference > 0.02 || heightDifference > 0.02 || dpiDifference > 2) throw new Error("The Reynolds window size or display scaling changed. Pause and reconnect so the screen can be located again automatically.");
    return this.current;
  }

  private assertRegion(region: ReynoldsRect, window: WindowInfo): void {
    if (region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 || region.x + region.width > window.Width || region.y + region.height > window.Height) throw new Error("An automatically detected Reynolds region is outside the current client window.");
  }

  private async requireForeground(window: WindowInfo): Promise<void> {
    const verified = await acquireVerifiedForeground(window.Handle, {
      activeHandle: async () => (await this.helper.invoke<{ handle: number }>("active")).handle,
      requestForeground: async () => { await this.helper.invoke("foreground", { handle: window.Handle }); },
      wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    });
    if (!verified) throw new Error("Reynolds could not be safely brought into focus before a permitted input action. The job paused without sending input.");
  }
}

export class UnsupportedReynoldsScreenDriver implements ReynoldsScreenDriver {
  private error(): never { throw new Error("Reynolds Phone Lookup requires Windows and an open ERA-IGNITE session."); }
  async testConnection(): Promise<ReynoldsConnectionStatus> { return { supported: false, connected: false, message: "Reynolds Phone Lookup requires Windows." }; }
  captureClient(): Promise<Buffer> { return Promise.reject(this.error()); }
  automationElements(): Promise<ReynoldsAutomationElement[]> { return Promise.reject(this.error()); }
  beginTransaction(): Promise<void> { return Promise.reject(this.error()); }
  capture(): Promise<Buffer> { return Promise.reject(this.error()); }
  replaceVin(): Promise<void> { return Promise.reject(this.error()); }
  readVinValue(): Promise<string | undefined> { return Promise.reject(this.error()); }
  triggerSearch(): Promise<number> { return Promise.reject(this.error()); }
  finishPassiveTransaction(): void {}
  dispose(): Promise<void> { return Promise.resolve(); }
}
