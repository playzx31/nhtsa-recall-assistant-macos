import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import type { ReynoldsCalibrationProfile, ReynoldsConnectionStatus, ReynoldsPoint, ReynoldsRect } from "../shared/contracts";
import { ReynoldsActionBudget } from "../shared/state-machine";
import { REYNOLDS_NATIVE_HELPER_SCRIPT } from "./native-helper-script";

interface WindowInfo { Handle: number; Title: string; X: number; Y: number; Width: number; Height: number; Dpi: number }
interface NativeResponse { id: string; ok: boolean; result?: unknown; error?: string }

export interface ReynoldsScreenDriver {
  testConnection(profile?: ReynoldsCalibrationProfile): Promise<ReynoldsConnectionStatus>;
  beginCalibration(): Promise<ReynoldsConnectionStatus>;
  captureCursorPoint(): Promise<ReynoldsPoint>;
  beginTransaction(profile: ReynoldsCalibrationProfile): Promise<void>;
  capture(profile: ReynoldsCalibrationProfile, region: ReynoldsRect): Promise<Buffer>;
  replaceVin(profile: ReynoldsCalibrationProfile, vin: string, budget: ReynoldsActionBudget): Promise<void>;
  triggerSearch(profile: ReynoldsCalibrationProfile, budget: ReynoldsActionBudget, exceptional?: boolean): Promise<number>;
  finishPassiveTransaction(): void;
  dispose(): Promise<void>;
}

class PowerShellNativeHelper {
  private child?: ChildProcessWithoutNullStreams;
  private lines?: Interface;
  private nextId = 0;
  private readonly pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();

  private start(): void {
    if (this.child && !this.child.killed) return;
    const encoded = Buffer.from(REYNOLDS_NATIVE_HELPER_SCRIPT, "utf16le").toString("base64");
    this.child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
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
    this.child.once("exit", (code) => { if (code !== 0) fail(`The Windows screen helper stopped unexpectedly (${code ?? "unknown"}).`); });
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
  }
}

export class GuardedReynoldsScreenDriver implements ReynoldsScreenDriver {
  private readonly helper = new PowerShellNativeHelper();
  private current?: WindowInfo;
  private passive = false;

  async testConnection(profile?: ReynoldsCalibrationProfile): Promise<ReynoldsConnectionStatus> {
    if (process.platform !== "win32") return { supported: false, connected: false, message: "Reynolds Phone Lookup requires Windows and an open ERA-IGNITE session." };
    const response = await this.helper.invoke<WindowInfo[] | WindowInfo>("windows");
    const windows = Array.isArray(response) ? response : response ? [response] : [];
    const candidates = windows.filter((item) => /ERA|IGNITE|REYNOLDS/i.test(item.Title));
    const selected = profile
      ? candidates.find((item) => item.Title === profile.windowTitle) ?? candidates.find((item) => item.Title.includes(profile.windowTitle) || profile.windowTitle.includes(item.Title))
      : candidates[0];
    if (!selected) return { supported: true, connected: false, message: "No open Reynolds ERA-IGNITE window was found. Log in and open Search Customers and Vehicles, then try again." };
    this.current = selected;
    return { supported: true, connected: true, message: "Reynolds ERA-IGNITE window found. Page anchors will be verified before any input.", windowTitle: selected.Title, clientWidth: selected.Width, clientHeight: selected.Height, dpi: selected.Dpi };
  }

  async beginCalibration(): Promise<ReynoldsConnectionStatus> {
    const connection = await this.testConnection();
    if (!connection.connected || !this.current) return connection;
    await this.helper.invoke("foreground", { handle: this.current.Handle });
    return connection;
  }

  async captureCursorPoint(): Promise<ReynoldsPoint> {
    if (!this.current) throw new Error("Test the Reynolds connection before calibrating.");
    await this.helper.invoke("foreground", { handle: this.current.Handle });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const point = await this.helper.invoke<{ x: number; y: number }>("cursor");
    const relative = { x: point.x - this.current.X, y: point.y - this.current.Y };
    if (relative.x < 0 || relative.y < 0 || relative.x > this.current.Width || relative.y > this.current.Height) throw new Error("The pointer was outside the Reynolds client window. Keep it over the requested Reynolds target during the countdown.");
    return relative;
  }

  async beginTransaction(profile: ReynoldsCalibrationProfile): Promise<void> {
    const window = await this.resolveWindow(profile);
    await this.helper.invoke("foreground", { handle: window.Handle });
    await new Promise((resolve) => setTimeout(resolve, 180));
    this.passive = false;
  }

  async capture(profile: ReynoldsCalibrationProfile, region: ReynoldsRect): Promise<Buffer> {
    const window = await this.resolveWindow(profile);
    this.assertRegion(region, window);
    const result = await this.helper.invoke<{ png: string }>("capture", { x: window.X + region.x, y: window.Y + region.y, width: region.width, height: region.height }, 20_000);
    return Buffer.from(result.png, "base64");
  }

  async replaceVin(profile: ReynoldsCalibrationProfile, vin: string, budget: ReynoldsActionBudget): Promise<void> {
    if (this.passive) throw new Error("Reynolds input is blocked while a searched result is being classified.");
    const window = await this.resolveWindow(profile);
    this.assertRegion(profile.vinInputRegion, window);
    await this.requireForeground(window);
    budget.assertClickTarget("vin"); budget.recordInput("focus-vin");
    const x = window.X + Math.round(profile.vinInputRegion.x + profile.vinInputRegion.width / 2);
    const y = window.Y + Math.round(profile.vinInputRegion.y + profile.vinInputRegion.height / 2);
    await this.helper.invoke("click", { x, y });
    await this.requireForeground(window);
    budget.recordInput("select-vin"); await this.helper.invoke("selectAll");
    budget.recordInput("type-vin"); await this.helper.invoke("typeText", { text: vin });
  }

  async triggerSearch(profile: ReynoldsCalibrationProfile, budget: ReynoldsActionBudget, exceptional = false): Promise<number> {
    const window = await this.resolveWindow(profile);
    await this.requireForeground(window);
    const count = budget.recordSearch(exceptional);
    await this.helper.invoke("f5");
    this.passive = true;
    return count;
  }

  finishPassiveTransaction(): void { this.passive = false; }
  dispose(): Promise<void> { return this.helper.dispose(); }

  private async resolveWindow(profile: ReynoldsCalibrationProfile): Promise<WindowInfo> {
    const connection = await this.testConnection(profile);
    if (!connection.connected || !this.current) throw new Error(connection.message);
    const widthDifference = Math.abs(this.current.Width - profile.clientWidth) / profile.clientWidth;
    const heightDifference = Math.abs(this.current.Height - profile.clientHeight) / profile.clientHeight;
    const dpiDifference = Math.abs(this.current.Dpi - profile.dpi);
    if (widthDifference > 0.02 || heightDifference > 0.02 || dpiDifference > 2) throw new Error("The Reynolds window size or display scaling changed. Pause and recalibrate before continuing.");
    return this.current;
  }

  private assertRegion(region: ReynoldsRect, window: WindowInfo): void {
    if (region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 || region.x + region.width > window.Width || region.y + region.height > window.Height) throw new Error("A saved Reynolds calibration region is outside the current client window.");
  }

  private async requireForeground(window: WindowInfo): Promise<void> {
    const active = await this.helper.invoke<{ handle: number }>("active");
    if (String(active.handle) !== String(window.Handle)) throw new Error("Reynolds lost focus before a permitted input action. The job paused without sending input.");
  }
}

export class UnsupportedReynoldsScreenDriver implements ReynoldsScreenDriver {
  private error(): never { throw new Error("Reynolds Phone Lookup requires Windows and an open ERA-IGNITE session."); }
  async testConnection(): Promise<ReynoldsConnectionStatus> { return { supported: false, connected: false, message: "Reynolds Phone Lookup requires Windows." }; }
  beginCalibration(): Promise<ReynoldsConnectionStatus> { return Promise.resolve({ supported: false, connected: false, message: "Reynolds Phone Lookup requires Windows." }); }
  captureCursorPoint(): Promise<ReynoldsPoint> { return Promise.reject(this.error()); }
  beginTransaction(): Promise<void> { return Promise.reject(this.error()); }
  capture(): Promise<Buffer> { return Promise.reject(this.error()); }
  replaceVin(): Promise<void> { return Promise.reject(this.error()); }
  triggerSearch(): Promise<number> { return Promise.reject(this.error()); }
  finishPassiveTransaction(): void {}
  dispose(): Promise<void> { return Promise.resolve(); }
}
