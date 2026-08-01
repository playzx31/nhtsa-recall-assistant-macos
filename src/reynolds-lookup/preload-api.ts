import { ipcRenderer } from "electron";
import type { CalibrationPointStep, ReynoldsJobSnapshot, ReynoldsRendererApi, ReynoldsSettings, StartReynoldsJobRequest } from "./shared/contracts";

export const reynoldsLookupApi: ReynoldsRendererApi = {
  getInitialState: () => ipcRenderer.invoke("reynolds:get-initial-state"),
  testConnection: () => ipcRenderer.invoke("reynolds:test-connection"),
  selectWorkbook: () => ipcRenderer.invoke("reynolds:select-workbook"),
  inspectWorkbook: (path: string) => ipcRenderer.invoke("reynolds:inspect-workbook", path),
  selectOutputDirectory: (defaultPath: string) => ipcRenderer.invoke("reynolds:select-output-directory", defaultPath),
  saveSettings: (settings: ReynoldsSettings) => ipcRenderer.invoke("reynolds:save-settings", settings),
  beginCalibration: () => ipcRenderer.invoke("reynolds:begin-calibration"),
  captureCalibrationPoint: (step: CalibrationPointStep) => ipcRenderer.invoke("reynolds:capture-calibration-point", step),
  resetCalibration: () => ipcRenderer.invoke("reynolds:reset-calibration"),
  start: (request: StartReynoldsJobRequest) => ipcRenderer.invoke("reynolds:start", request),
  pause: () => ipcRenderer.invoke("reynolds:pause"),
  resume: () => ipcRenderer.invoke("reynolds:resume"),
  stop: () => ipcRenderer.invoke("reynolds:stop"),
  openOutput: (kind: "workbook" | "folder" | "audit") => ipcRenderer.invoke("reynolds:open-output", kind),
  snapshot: () => ipcRenderer.invoke("reynolds:snapshot"),
  onSnapshot: (listener: (snapshot: ReynoldsJobSnapshot) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: ReynoldsJobSnapshot) => listener(snapshot);
    ipcRenderer.on("reynolds:snapshot", wrapped);
    return () => ipcRenderer.removeListener("reynolds:snapshot", wrapped);
  },
};
