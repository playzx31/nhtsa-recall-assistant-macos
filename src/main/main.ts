import path from "node:path";
import { promises as fs } from "node:fs";
import squirrelStartup from "electron-squirrel-startup";
import { app, BrowserWindow, dialog, ipcMain, net, Notification, shell } from "electron";
import { z } from "zod";
import type { AppSettings, JobSnapshot } from "../shared/contracts";
import { createRecallSource } from "./services/source";
import { JobEngine } from "./services/job-engine";
import { JournalStore } from "./services/journal";
import { DEFAULT_SETTINGS, SettingsStore } from "./services/settings";
import { WorkbookService } from "./services/workbook";
import { registerInventoryScraperModule } from "../inventory-scraper/main/register";
import { registerReynoldsLookupModule } from "../reynolds-lookup/main/register";

if (squirrelStartup) app.quit();

const windowsRendererCompatibilityMode = process.argv.includes("--windows-renderer-compatibility")
  || (process.platform === "win32" && Boolean(process.env.PORTABLE_EXECUTABLE_FILE));

// Keep the compatibility exception limited to Chromium's GPU helper on Windows.
// The local UI renderer remains sandboxed unless its first window cannot render.
if (process.platform === "win32") {
  app.commandLine.appendSwitch("disable-gpu-sandbox");
}

const launchSmokeRequested = process.argv.some((arg) => arg.startsWith("--launch-smoke-output="));
const reynoldsWorkflowSmokeRequested = process.argv.some((arg) => arg.startsWith("--reynolds-workflow-smoke-input="));
const singleInstance = launchSmokeRequested || reynoldsWorkflowSmokeRequested || app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

let mainWindow: BrowserWindow | null = null;
let settingsStore: SettingsStore;
let jobEngine: JobEngine;
let sourcesToDisconnect: Array<{ disconnect(): Promise<void> }> = [];
let browserShutdownStarted = false;
let mainWindowReadyToShow = false;

const pacingSchema = z.object({ mode: z.enum(["safe", "custom"]), delaySeconds: z.number().int().min(5).max(300) });
const settingsSchema = z.object({
  outputDirectory: z.string().max(1024),
  sheetName: z.string().max(128),
  recallSource: z.enum(["nhtsa", "ford"]),
  testLimit: z.union([z.literal(1), z.literal(2), z.literal(5), z.literal(10)]),
  pacing: pacingSchema,
});
const startSchema = z.object({
  workbookPath: z.string().min(1).max(1024),
  sheetName: z.string().min(1).max(128),
  outputDirectory: z.string().min(1).max(1024),
  recallSource: z.enum(["nhtsa", "ford"]),
  runMode: z.enum(["test", "full"]),
  testLimit: z.union([z.literal(1), z.literal(2), z.literal(5), z.literal(10)]),
  pacing: pacingSchema,
  overwriteExisting: z.boolean(),
});

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index >= 0) return process.argv[index + 1];
  return process.argv.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

const smokeDiagnosticPath = argValue("--launch-smoke-output");
async function smokeDiagnostic(stage: string, details?: unknown): Promise<void> {
  if (!smokeDiagnosticPath) return;
  const line = `${new Date().toISOString()} ${stage}${details === undefined ? "" : ` ${typeof details === "string" ? details : JSON.stringify(details)}`}\r\n`;
  await fs.mkdir(path.dirname(smokeDiagnosticPath), { recursive: true }).catch(() => undefined);
  await fs.appendFile(`${smokeDiagnosticPath}.log`, line, "utf8").catch(() => undefined);
}

void smokeDiagnostic("main-loaded", { argv: process.argv });
process.on("uncaughtException", (error) => { void smokeDiagnostic("uncaught-exception", error.stack ?? error.message); });
process.on("unhandledRejection", (error) => { void smokeDiagnostic("unhandled-rejection", error instanceof Error ? error.stack : String(error)); });

let compatibilityRelaunchStarted = false;
function relaunchInWindowsCompatibilityMode(reason: string, details?: unknown): void {
  if (process.platform !== "win32" || windowsRendererCompatibilityMode || compatibilityRelaunchStarted) return;
  compatibilityRelaunchStarted = true;
  void smokeDiagnostic(reason, details);
  app.relaunch({ args: [...process.argv.slice(1), "--windows-renderer-compatibility"] });
  app.exit(0);
}

app.on("child-process-gone", (_event, details) => {
  void smokeDiagnostic("child-process-gone", details);
  const sandboxLaunchFailure = process.platform === "win32"
    && !windowsRendererCompatibilityMode
    && details.type === "GPU"
    && (details.reason === "launch-failed" || details.exitCode === -1073741515);
  if (sandboxLaunchFailure) relaunchInWindowsCompatibilityMode("windows-sandbox-launch-failed", details);
});

function emitSnapshot(snapshot: JobSnapshot): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("job:snapshot", snapshot);
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    title: `NHTSA Recall Assistant for Mac v${app.getVersion()}`,
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 720,
    show: false,
    backgroundColor: "#070a10",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !windowsRendererCompatibilityMode,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.once("ready-to-show", () => {
    mainWindowReadyToShow = true;
    window.show();
    void smokeDiagnostic("ready-to-show");
  });
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  else void window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  return window;
}

function registerIpc(workbook: WorkbookService): void {
  ipcMain.handle("app:get-initial-state", async () => ({ version: app.getVersion(), settings: await settingsStore.load(), snapshot: jobEngine.snapshot() }));
  ipcMain.handle("workbook:select", async () => {
    const result = await dialog.showOpenDialog(mainWindow!, { title: "Select an XLSX workbook", properties: ["openFile"], filters: [{ name: "Excel workbook", extensions: ["xlsx"] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    return workbook.inspect(result.filePaths[0]);
  });
  ipcMain.handle("workbook:inspect", async (_event, value: unknown) => workbook.inspect(z.string().min(1).max(1024).parse(value)));
  ipcMain.handle("output:select-directory", async (_event, value: unknown) => {
    const defaultPath = z.string().max(1024).parse(value);
    const result = await dialog.showOpenDialog(mainWindow!, { title: "Choose output folder", defaultPath: defaultPath || app.getPath("documents"), properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("settings:save", async (_event, value: unknown) => settingsStore.save(settingsSchema.parse(value) as AppSettings));
  ipcMain.handle("job:start", async (_event, value: unknown) => jobEngine.start(startSchema.parse(value)));
  ipcMain.handle("job:pause", async () => jobEngine.pause());
  ipcMain.handle("job:resume", async () => jobEngine.resume());
  ipcMain.handle("job:stop-after-current", async () => jobEngine.stopAfterCurrent());
  ipcMain.handle("job:retry-errors", async () => jobEngine.retryErrors());
  ipcMain.handle("browser:launch", async (_event, value: unknown) => jobEngine.launchBrowser(z.enum(["nhtsa", "ford"]).parse(value)));
  ipcMain.handle("output:open", async (_event, value: unknown) => {
    const kind = z.enum(["output", "folder", "errors"]).parse(value);
    const snapshot = jobEngine.snapshot();
    const selectedPath = kind === "output" ? snapshot.outputPath : kind === "errors" ? snapshot.errorReportPath : snapshot.outputDirectory;
    if (!selectedPath) return { ok: false, message: "No output is available yet." };
    const error = await shell.openPath(selectedPath);
    return error ? { ok: false, message: error } : { ok: true };
  });
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

if (singleInstance) app.whenReady().then(async () => {
  await smokeDiagnostic("app-ready");
  const userData = app.getPath("userData");
  await smokeDiagnostic("user-data", userData);
  settingsStore = new SettingsStore(userData);
  const workbook = new WorkbookService();
  const sources = {
    nhtsa: createRecallSource("nhtsa", path.join(userData, "chrome-profile-nhtsa"), path.join(userData, "diagnostics")),
    ford: createRecallSource("ford", path.join(userData, "chrome-profile-ford"), path.join(userData, "diagnostics")),
  };
  sourcesToDisconnect = Object.values(sources);
  jobEngine = new JobEngine({
    workbook,
    journals: new JournalStore(userData),
    sources,
    diagnosticsPath: path.join(userData, "diagnostics"),
    emit: emitSnapshot,
    alert: (message) => {
      shell.beep();
      if (Notification.isSupported()) new Notification({ title: "NHTSA Recall Assistant needs attention", body: message }).show();
    },
    isOnline: () => net.isOnline(),
  });
  await jobEngine.initialize();
  await smokeDiagnostic("engine-initialized");
  registerIpc(workbook);
  await smokeDiagnostic("ipc-registered");
  const inventoryScraper = await registerInventoryScraperModule({ userDataPath: userData, getWindow: () => mainWindow });
  sourcesToDisconnect.push({ disconnect: () => inventoryScraper.shutdown() });
  const reynoldsLookup = await registerReynoldsLookupModule({
    userDataPath: userData,
    getWindow: () => mainWindow,
    alert: (message) => {
      shell.beep();
      if (Notification.isSupported()) new Notification({ title: "Reynolds Phone Lookup needs attention", body: message }).show();
    },
  });
  sourcesToDisconnect.push({ disconnect: () => reynoldsLookup.shutdown() });
  const reynoldsOcrSmokeOutput = argValue("--reynolds-ocr-smoke-output");
  if (reynoldsOcrSmokeOutput) await reynoldsLookup.runSyntheticOcrSmoke(reynoldsOcrSmokeOutput);
  mainWindow = createWindow();
  await smokeDiagnostic("window-created");
  if (process.platform === "win32" && !windowsRendererCompatibilityMode) {
    setTimeout(() => {
      if (!mainWindowReadyToShow) relaunchInWindowsCompatibilityMode("windows-renderer-ready-timeout");
    }, 8_000);
  }
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => { void smokeDiagnostic("did-fail-load", { code, description, url }); });
  mainWindow.webContents.on("render-process-gone", (_event, details) => { void smokeDiagnostic("render-process-gone", details); });
  const reynoldsWorkflowSmokeInput = argValue("--reynolds-workflow-smoke-input");
  const reynoldsWorkflowSmokeOutput = argValue("--reynolds-workflow-smoke-output");
  if (reynoldsWorkflowSmokeInput && reynoldsWorkflowSmokeOutput) {
    await new Promise<void>((resolve) => {
      if (!mainWindow!.webContents.isLoading()) resolve();
      else mainWindow!.webContents.once("did-finish-load", () => resolve());
    });
    await mainWindow.webContents.executeJavaScript("document.querySelector('[data-app-area=reynolds]')?.click()");
    await reynoldsLookup.runSyntheticWorkflowSmoke({
      workbookPath: reynoldsWorkflowSmokeInput,
      sheetName: "Sheet1",
      outputDirectory: path.dirname(reynoldsWorkflowSmokeOutput),
      mode: "full",
      overwriteExisting: false,
    }, reynoldsWorkflowSmokeOutput);
    const image = await mainWindow.webContents.capturePage();
    await fs.writeFile(`${reynoldsWorkflowSmokeOutput}.png`, image.toPNG());
    app.quit();
    return;
  }
  const smokeOutput = argValue("--launch-smoke-output");
  if (smokeOutput) {
    const captureSmokeWindow = async () => {
      await smokeDiagnostic("did-finish-load");
      await fs.mkdir(path.dirname(smokeOutput), { recursive: true });
      const metadata = JSON.stringify({ launched: true, title: mainWindow!.getTitle(), capturedAt: new Date().toISOString() }, null, 2);
      if (process.argv.includes("--launch-smoke-metadata-only")) {
        await fs.writeFile(`${smokeOutput}.json`, metadata);
        app.quit();
        return;
      }
      if (argValue("--launch-smoke-area") === "inventory") {
        await mainWindow!.webContents.executeJavaScript("document.querySelector('[data-app-area=inventory]')?.click()");
      }
      if (argValue("--launch-smoke-area") === "reynolds") {
        await mainWindow!.webContents.executeJavaScript("document.querySelector('[data-app-area=reynolds]')?.click()");
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const image = await mainWindow!.webContents.capturePage();
      await fs.writeFile(smokeOutput, image.toPNG());
      await fs.writeFile(`${smokeOutput}.json`, metadata);
      app.quit();
    };
    if (mainWindowReadyToShow) void captureSmokeWindow();
    else mainWindow.once("ready-to-show", () => { void captureSmokeWindow(); });
  }
}).catch(async (error) => {
  await smokeDiagnostic("ready-handler-failed", error instanceof Error ? error.stack : String(error));
  app.quit();
});

app.on("window-all-closed", () => app.quit());

app.on("before-quit", (event) => {
  if (browserShutdownStarted || sourcesToDisconnect.length === 0) return;
  event.preventDefault();
  browserShutdownStarted = true;
  void Promise.allSettled(sourcesToDisconnect.map((source) => source.disconnect()))
    .finally(() => app.quit());
});
