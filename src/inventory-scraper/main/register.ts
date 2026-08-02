import path from "node:path";
import { dialog, ipcMain, shell, type BrowserWindow } from "electron";
import { z } from "zod";
import type { InventorySettings, StartInventoryJobRequest } from "../shared/contracts";
import { validateWebsiteInputs } from "../shared/url-policy";
import { inventoryFileNameSchema, inventoryRendererSettingsSchema, inventorySiteIdSchema, inventoryVinSchema, startInventoryJobSchema, websiteValuesSchema } from "../shared/schemas";
import { InventoryBrowserSession } from "./browser";
import { DealershipCrawler } from "./crawler";
import { InventoryWorkbookExporter } from "./exporter";
import { InventoryJobEngine } from "./job-engine";
import { InventoryJournalStore } from "./journal";
import { InventorySettingsStore } from "./settings";
import { InventoryUrlImportService } from "./url-import";

export interface InventoryScraperModule {
  shutdown(): Promise<void>;
}

interface RegisterOptions {
  userDataPath: string;
  getWindow(): BrowserWindow | null;
}

export async function registerInventoryScraperModule(options: RegisterOptions): Promise<InventoryScraperModule> {
  const root = path.join(options.userDataPath, "inventory-scraper");
  const settingsStore = new InventorySettingsStore(path.join(root, "settings"));
  const journal = new InventoryJournalStore(path.join(root, "jobs"));
  const browser = new InventoryBrowserSession(path.join(root, "browser-state.json"));
  const crawler = new DealershipCrawler(browser);
  const exporter = new InventoryWorkbookExporter();
  const importer = new InventoryUrlImportService();
  const emit = (snapshot: ReturnType<InventoryJobEngine["snapshot"]>) => {
    const window = options.getWindow();
    if (window && !window.isDestroyed()) window.webContents.send("inventory:snapshot", snapshot);
  };
  const engine = new InventoryJobEngine({ crawler, journal, emit, cancelActive: () => browser.cancelActive() });
  await engine.initialize();

  ipcMain.handle("inventory:get-initial-state", async () => ({ settings: await settingsStore.load(), snapshot: engine.snapshot() }));
  ipcMain.handle("inventory:validate-websites", async (_event, value: unknown) => validateWebsiteInputs(websiteValuesSchema.parse(value)));
  ipcMain.handle("inventory:import-websites", async () => {
    const window = options.getWindow();
    if (!window) throw new Error("The application window is not available.");
    const selected = await dialog.showOpenDialog(window, {
      title: "Import dealership website list",
      properties: ["openFile"],
      filters: [{ name: "Website lists", extensions: ["txt", "csv", "xlsx"] }],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    return importer.import(selected.filePaths[0]);
  });
  ipcMain.handle("inventory:select-output-directory", async () => {
    const window = options.getWindow();
    if (!window) throw new Error("The application window is not available.");
    const current = await settingsStore.load();
    const selected = await dialog.showOpenDialog(window, {
      title: "Choose Inventory Scraper output folder",
      defaultPath: current.outputDirectory || undefined,
      properties: ["openDirectory", "createDirectory"],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    await settingsStore.save({ ...current, outputDirectory: selected.filePaths[0] });
    return selected.filePaths[0];
  });
  ipcMain.handle("inventory:update-settings", async (_event, value: unknown) => {
    const renderer = inventoryRendererSettingsSchema.parse(value);
    const current = await settingsStore.load();
    const next: InventorySettings = { ...current, ...renderer };
    return settingsStore.save(next);
  });
  ipcMain.handle("inventory:start", async (_event, value: unknown) => {
    const request = startInventoryJobSchema.parse(value) as StartInventoryJobRequest;
    const revalidated = validateWebsiteInputs(request.websites.map((site) => site.originalUrl));
    if (revalidated.rejected.length || revalidated.accepted.length !== request.websites.length) {
      throw new Error("One or more dealership addresses changed after validation. Validate the website list again.");
    }
    return engine.start({ ...request, websites: revalidated.accepted, options: { ...request.options, includeNew: false, includeUsed: true } });
  });
  ipcMain.handle("inventory:resume", async () => engine.resume());
  ipcMain.handle("inventory:cancel", async () => engine.cancel());
  ipcMain.handle("inventory:retry-site", async (_event, value: unknown) => engine.retrySite(inventorySiteIdSchema.parse(value)));
  ipcMain.handle("inventory:set-vehicle-included", async (_event, value: unknown) => {
    const parsed = z.object({ vin: inventoryVinSchema, included: z.boolean() }).parse(value);
    return engine.setVehicleIncluded(parsed.vin, parsed.included);
  });
  ipcMain.handle("inventory:export", async (_event, value: unknown) => {
    const fileName = inventoryFileNameSchema.parse(value);
    const settings = await settingsStore.load();
    const result = await exporter.export(engine.snapshot(), settings.outputDirectory, fileName);
    await engine.recordExport(result);
    return result;
  });
  ipcMain.handle("inventory:open-output", async (_event, value: unknown) => {
    const kind = z.enum(["workbook", "folder", "report"]).parse(value);
    const snapshot = engine.snapshot();
    const settings = await settingsStore.load();
    const selectedPath = kind === "workbook" ? snapshot.outputPath : kind === "report" ? snapshot.reportPath : settings.outputDirectory;
    if (!selectedPath) return { ok: false, message: "No inventory output is available yet." };
    const error = await shell.openPath(selectedPath);
    return error ? { ok: false, message: error } : { ok: true };
  });

  return { shutdown: () => browser.disconnect() };
}
