import { contextBridge, ipcRenderer } from "electron";
import type { AppSettings, JobSnapshot, RecallSourceKind, RendererApi, StartJobRequest, WorkbookInspection } from "../shared/contracts";
import { inventoryScraperApi } from "../inventory-scraper/preload-api";
import { reynoldsLookupApi } from "../reynolds-lookup/preload-api";

const api: RendererApi = {
  getInitialState: () => ipcRenderer.invoke("app:get-initial-state"),
  selectWorkbook: () => ipcRenderer.invoke("workbook:select") as Promise<WorkbookInspection | null>,
  inspectWorkbook: (path: string) => ipcRenderer.invoke("workbook:inspect", path),
  selectOutputDirectory: (defaultPath: string) => ipcRenderer.invoke("output:select-directory", defaultPath),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke("settings:save", settings),
  startJob: (request: StartJobRequest) => ipcRenderer.invoke("job:start", request),
  pause: () => ipcRenderer.invoke("job:pause"),
  resume: () => ipcRenderer.invoke("job:resume"),
  resumeInterrupted: () => ipcRenderer.invoke("job:resume"),
  stopAfterCurrent: () => ipcRenderer.invoke("job:stop-after-current"),
  retryErrors: () => ipcRenderer.invoke("job:retry-errors"),
  launchBrowser: (source: RecallSourceKind) => ipcRenderer.invoke("browser:launch", source),
  openPath: (kind: "output" | "folder" | "errors") => ipcRenderer.invoke("output:open", kind),
  onSnapshot: (listener: (snapshot: JobSnapshot) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: JobSnapshot) => listener(snapshot);
    ipcRenderer.on("job:snapshot", wrapped);
    return () => ipcRenderer.removeListener("job:snapshot", wrapped);
  },
};

contextBridge.exposeInMainWorld("recallAssistant", api);
contextBridge.exposeInMainWorld("inventoryScraper", inventoryScraperApi);
contextBridge.exposeInMainWorld("reynoldsLookup", reynoldsLookupApi);
