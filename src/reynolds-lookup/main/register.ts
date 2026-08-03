import path from "node:path";
import { app, dialog, ipcMain, shell, type BrowserWindow } from "electron";
import type { PhoneAnalysis } from "../shared/phone";
import type { ReynoldsLayoutRecognition } from "./auto-discovery";
import type { ReynoldsSettings, StartReynoldsJobRequest } from "../shared/contracts";
import { outputDirectorySchema, outputKindSchema, reynoldsSettingsSchema, startReynoldsJobSchema, workbookPathSchema } from "../shared/schemas";
import { ReynoldsJobEngine, type ReynoldsOcrEngine } from "./job-engine";
import { ReynoldsJournalStore } from "./journal";
import type { ReynoldsScreenDriver } from "./screen-driver";
import { ReynoldsSettingsStore } from "./settings";
import { ReynoldsWorkbookService } from "./workbook";

export interface ReynoldsLookupModule {
  runSyntheticOcrSmoke(outputPath: string): Promise<void>;
  runSyntheticWorkflowSmoke(request: StartReynoldsJobRequest, outputPath: string): Promise<void>;
  shutdown(): Promise<void>;
}
interface RegisterOptions {
  userDataPath: string;
  getWindow(): BrowserWindow | null;
  alert(message: string): void;
}

class UnsupportedOcr implements ReynoldsOcrEngine {
  private error(): never { throw new Error("Local Reynolds screen recognition requires macOS."); }
  recognizeText(): Promise<{ text: string; confidence: number }> { return Promise.reject(this.error()); }
  recognizeLayout(): Promise<ReynoldsLayoutRecognition> { return Promise.reject(this.error()); }
  recognizeVin(): Promise<{ text: string; confidence: number }> { return Promise.reject(this.error()); }
  recognizePhone(): Promise<PhoneAnalysis> { return Promise.reject(this.error()); }
  dispose(): Promise<void> { return Promise.resolve(); }
}

export async function registerReynoldsLookupModule(options: RegisterOptions): Promise<ReynoldsLookupModule> {
  const root = path.join(options.userDataPath, "reynolds-phone-lookup");
  const settings = new ReynoldsSettingsStore(path.join(root, "settings"));
  const workbook = new ReynoldsWorkbookService();
  let driver: ReynoldsScreenDriver;
  let ocr: ReynoldsOcrEngine;
  if (process.platform === "darwin") {
    const [{ GuardedMacReynoldsScreenDriver, macHelperPath }, { LocalReynoldsOcr }] = await Promise.all([import("./screen-driver"), import("./ocr")]);
    driver = new GuardedMacReynoldsScreenDriver(macHelperPath(app.isPackaged, process.resourcesPath, app.getAppPath()));
    ocr = new LocalReynoldsOcr(path.join(root, "ocr-cache"));
  } else {
    const { UnsupportedReynoldsScreenDriver } = await import("./screen-driver");
    driver = new UnsupportedReynoldsScreenDriver();
    ocr = new UnsupportedOcr();
  }
  const engine = new ReynoldsJobEngine({
    workbook, journals: new ReynoldsJournalStore(root), settings, driver, ocr, alert: options.alert,
    emit: (snapshot) => {
      const window = options.getWindow();
      if (window && !window.isDestroyed()) window.webContents.send("reynolds:snapshot", snapshot);
    },
  });
  await engine.initialize();

  ipcMain.handle("reynolds:get-initial-state", async () => engine.initialState());
  ipcMain.handle("reynolds:test-connection", async () => (await engine.testConnection()).connection);
  ipcMain.handle("reynolds:select-workbook", async () => {
    const window = options.getWindow();
    if (!window) throw new Error("The application window is not available.");
    const selected = await dialog.showOpenDialog(window, { title: "Select Reynolds phone lookup workbook", properties: ["openFile"], filters: [{ name: "Excel workbook", extensions: ["xlsx"] }] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    return workbook.inspect(selected.filePaths[0]);
  });
  ipcMain.handle("reynolds:inspect-workbook", async (_event, value: unknown) => workbook.inspect(workbookPathSchema.parse(value)));
  ipcMain.handle("reynolds:select-output-directory", async (_event, value: unknown) => {
    const window = options.getWindow();
    if (!window) throw new Error("The application window is not available.");
    const defaultPath = outputDirectorySchema.parse(value);
    const selected = await dialog.showOpenDialog(window, { title: "Choose Reynolds output folder", defaultPath: defaultPath || undefined, properties: ["openDirectory", "createDirectory"] });
    return selected.canceled ? null : selected.filePaths[0] ?? null;
  });
  ipcMain.handle("reynolds:save-settings", async (_event, value: unknown) => engine.saveSettings(reynoldsSettingsSchema.parse(value) as ReynoldsSettings));
  ipcMain.handle("reynolds:start", async (_event, value: unknown) => engine.start(startReynoldsJobSchema.parse(value) as StartReynoldsJobRequest));
  ipcMain.handle("reynolds:pause", async () => engine.pause());
  ipcMain.handle("reynolds:resume", async () => engine.resume());
  ipcMain.handle("reynolds:stop", async () => engine.stop());
  ipcMain.handle("reynolds:snapshot", async () => engine.snapshot());
  ipcMain.handle("reynolds:open-output", async (_event, value: unknown) => {
    const kind = outputKindSchema.parse(value);
    const snapshot = engine.snapshot();
    const selectedPath = kind === "workbook" ? snapshot.outputPath : kind === "audit" ? snapshot.auditReportPath : snapshot.outputDirectory;
    if (!selectedPath) return { ok: false, message: "No Reynolds output is available yet." };
    const error = await shell.openPath(selectedPath);
    return error ? { ok: false, message: error } : { ok: true };
  });

  return {
    runSyntheticOcrSmoke: async (outputPath: string) => {
      if (process.platform !== "darwin") throw new Error("The packaged OCR smoke test requires macOS.");
      const { BrowserWindow } = await import("electron");
      const { promises: fs } = await import("node:fs");
      const smokeWindow = new BrowserWindow({ show: false, width: 1000, height: 180, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      const html = `<html><body style="margin:0;background:#fff;color:#000;font:74px Arial,sans-serif;display:flex;align-items:center;height:150px;padding-left:35px">(H) (586) 555-0123</body></html>`;
      await smokeWindow.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
      const image = (await smokeWindow.webContents.capturePage({ x: 0, y: 0, width: 1000, height: 150 })).toPNG();
      const result = await ocr.recognizePhone(image, 60);
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, JSON.stringify({ passed: "phone" in result && result.phone === "5865550123", result: "phone" in result ? { ...result, phone: "masked" } : result }, null, 2), "utf8");
      // Keep the hidden fixture window alive until the real main window exists; otherwise
      // Electron's window-all-closed handler would end this launch-smoke process early.
      setTimeout(() => { if (!smokeWindow.isDestroyed()) smokeWindow.destroy(); }, 5_000);
    },
    runSyntheticWorkflowSmoke: async (request: StartReynoldsJobRequest, outputPath: string) => {
      const { promises: fs } = await import("node:fs");
      await engine.start(request);
      const deadline = Date.now() + 90_000;
      let snapshot = engine.snapshot();
      while (snapshot.status === "running" || snapshot.status === "stopping") {
        if (Date.now() >= deadline) throw new Error("The packaged Reynolds workflow smoke test timed out.");
        await new Promise((resolve) => setTimeout(resolve, 200));
        snapshot = engine.snapshot();
      }
      await fs.mkdir(path.dirname(outputPath), { recursive: true });
      await fs.writeFile(outputPath, JSON.stringify({ passed: snapshot.status === "completed" && snapshot.counts.errors === 0, snapshot }, null, 2), "utf8");
      if (snapshot.status !== "completed" || snapshot.counts.errors > 0) throw new Error(snapshot.attentionMessage ?? "The packaged Reynolds workflow smoke test did not complete.");
    },
    shutdown: () => engine.dispose(),
  };
}
