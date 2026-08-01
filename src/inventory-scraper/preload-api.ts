import { ipcRenderer } from "electron";
import type { InventoryJobSnapshot, InventoryRendererApi, InventorySettings, StartInventoryJobRequest } from "./shared/contracts";

export const inventoryScraperApi: InventoryRendererApi = {
  getInitialState: () => ipcRenderer.invoke("inventory:get-initial-state"),
  validateWebsites: (values: string[]) => ipcRenderer.invoke("inventory:validate-websites", values),
  importWebsites: () => ipcRenderer.invoke("inventory:import-websites"),
  selectOutputDirectory: () => ipcRenderer.invoke("inventory:select-output-directory"),
  updateSettings: (settings: Omit<InventorySettings, "outputDirectory">) => ipcRenderer.invoke("inventory:update-settings", settings),
  start: (request: StartInventoryJobRequest) => ipcRenderer.invoke("inventory:start", request),
  resume: () => ipcRenderer.invoke("inventory:resume"),
  cancel: () => ipcRenderer.invoke("inventory:cancel"),
  retrySite: (siteId: string) => ipcRenderer.invoke("inventory:retry-site", siteId),
  setVehicleIncluded: (vin: string, included: boolean) => ipcRenderer.invoke("inventory:set-vehicle-included", { vin, included }),
  exportWorkbook: (fileName: string) => ipcRenderer.invoke("inventory:export", fileName),
  openOutput: (kind: "workbook" | "folder" | "report") => ipcRenderer.invoke("inventory:open-output", kind),
  onSnapshot: (listener: (snapshot: InventoryJobSnapshot) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: InventoryJobSnapshot) => listener(snapshot);
    ipcRenderer.on("inventory:snapshot", wrapped);
    return () => ipcRenderer.removeListener("inventory:snapshot", wrapped);
  },
};
