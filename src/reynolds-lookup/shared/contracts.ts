export type ReynoldsWorkflowState =
  | "IDLE"
  | "INSPECTING_WORKBOOK"
  | "READY"
  | "PREFLIGHT"
  | "LOAD_ROW"
  | "VALIDATE_ROW"
  | "LOCK_TRANSACTION"
  | "VERIFY_REYNOLDS"
  | "FOCUS_VIN_FIELD"
  | "ENTER_VIN"
  | "VERIFY_ENTERED_VIN"
  | "CAPTURE_RESULT_BASELINE"
  | "TRIGGER_SEARCH"
  | "WAIT_FOR_RESULT"
  | "RESULT_FOUND"
  | "NO_RECORD"
  | "READ_PHONE_REGION"
  | "VALIDATE_PHONE"
  | "FOUND_NO_PHONE"
  | "VERIFY_WORKBOOK_ROW"
  | "WRITE_PHONE"
  | "SAVE"
  | "COMPLETE_ROW"
  | "RETRY_SEARCH"
  | "NEEDS_ATTENTION"
  | "SYNC_ERROR"
  | "PAUSE_REQUESTED"
  | "PAUSED"
  | "STOPPING"
  | "STOPPED"
  | "COMPLETE";

export type ReynoldsJobStatus = "idle" | "ready" | "running" | "paused" | "stopping" | "stopped" | "needs-attention" | "completed";
export type ReynoldsRowStatus = "FOUND_PHONE" | "FOUND_NO_PHONE" | "NO_RECORD" | "MULTIPLE_RESULTS" | "PHONE_UNREADABLE" | "PHONE_AMBIGUOUS" | "INVALID_VIN" | "SKIPPED_EXISTING" | "NEEDS_ATTENTION" | "SYNC_ERROR" | "ERROR";

export interface ReynoldsPoint { x: number; y: number }
export interface ReynoldsRect extends ReynoldsPoint { width: number; height: number }

export type CalibrationPointStep =
  | "connectionTopLeft" | "connectionBottomRight"
  | "pageTitleTopLeft" | "pageTitleBottomRight"
  | "vinTopLeft" | "vinBottomRight"
  | "resultsTopLeft" | "resultsBottomRight"
  | "phoneHeaderTopLeft" | "phoneHeaderBottomRight"
  | "phoneDataTopLeft" | "phoneDataBottomRight";

export const CALIBRATION_STEPS: CalibrationPointStep[] = [
  "connectionTopLeft", "connectionBottomRight",
  "pageTitleTopLeft", "pageTitleBottomRight",
  "vinTopLeft", "vinBottomRight",
  "resultsTopLeft", "resultsBottomRight",
  "phoneHeaderTopLeft", "phoneHeaderBottomRight",
  "phoneDataTopLeft", "phoneDataBottomRight",
];

export interface ReynoldsCalibrationProfile {
  id: string;
  createdAt: string;
  windowTitle: string;
  clientWidth: number;
  clientHeight: number;
  dpi: number;
  connectionRegion: ReynoldsRect;
  pageTitleRegion: ReynoldsRect;
  vinInputRegion: ReynoldsRect;
  resultsRegion: ReynoldsRect;
  phoneHeaderRegion: ReynoldsRect;
  phoneDataRegion: ReynoldsRect;
}

export interface ReynoldsCalibrationDraft {
  windowTitle: string;
  clientWidth: number;
  clientHeight: number;
  dpi: number;
  points: Partial<Record<CalibrationPointStep, ReynoldsPoint>>;
  nextStep?: CalibrationPointStep;
}

export interface ReynoldsConnectionStatus {
  supported: boolean;
  connected: boolean;
  message: string;
  windowTitle?: string;
  clientWidth?: number;
  clientHeight?: number;
  dpi?: number;
}

export interface ReynoldsColumnMapping {
  headerRow: number;
  vin: number;
  phoneNumber: number;
}

export interface ReynoldsSheetInspection {
  name: string;
  mapping: ReynoldsColumnMapping | null;
  headerLabels: { vin?: string; phoneNumber?: string };
  totalRows: number;
  eligibleRows: number;
  blankVins: number;
  invalidVins: number;
  existingPhones: number;
  error?: string;
}

export interface ReynoldsWorkbookInspection {
  path: string;
  fileName: string;
  sheets: ReynoldsSheetInspection[];
}

export interface ReynoldsSettings {
  outputDirectory: string;
  sheetName: string;
  overwriteExisting: boolean;
  pollIntervalMs: number;
  resultTimeoutMs: number;
  stableConfirmations: number;
  maximumVinEntryRetries: number;
  minimumOcrConfidence: number;
  multipleResultsPolicy: "first-confident";
  calibration?: ReynoldsCalibrationProfile;
}

export interface StartReynoldsJobRequest {
  workbookPath: string;
  sheetName: string;
  outputDirectory: string;
  mode: "one" | "five" | "full";
  overwriteExisting: boolean;
}

export interface ReynoldsCounts {
  totalRows: number;
  eligible: number;
  processed: number;
  phonesFound: number;
  noRecords: number;
  foundWithoutPhone: number;
  multipleResults: number;
  skippedExisting: number;
  blankVins: number;
  invalidVins: number;
  needsReview: number;
  errors: number;
  remaining: number;
}

export interface ReynoldsActivityEntry {
  id: string;
  timestamp: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
  details?: string;
}

export interface ReynoldsCompletedRow {
  row: number;
  vin: string;
  status: ReynoldsRowStatus;
  phoneFound: boolean;
  maskedPhone?: string;
  searchTriggerCount: number;
  ocrConfidence?: number;
  multipleResults?: boolean;
  visualRowIndex?: number;
  completedAt: string;
}

export interface ReynoldsRowError {
  row: number;
  maskedVin: string;
  status: ReynoldsRowStatus;
  reason: string;
  searchTriggerCount: number;
  timestamp: string;
}

export interface ReynoldsJobSnapshot {
  id?: string;
  status: ReynoldsJobStatus;
  workflowState: ReynoldsWorkflowState;
  updatedAt: string;
  currentVin?: string;
  currentRow?: number;
  searchTriggerCount: number;
  ocrStatus: "idle" | "loading" | "reading" | "verified" | "unreadable";
  lastCompletedResult?: string;
  attentionMessage?: string;
  outputPath?: string;
  outputDirectory?: string;
  auditReportPath?: string;
  counts: ReynoldsCounts;
  logs: ReynoldsActivityEntry[];
  canResume: boolean;
  connection: ReynoldsConnectionStatus;
  calibrationDraft?: ReynoldsCalibrationDraft;
}

export interface ReynoldsInitialState {
  settings: ReynoldsSettings;
  snapshot: ReynoldsJobSnapshot;
  workbook?: ReynoldsWorkbookInspection;
}

export interface ReynoldsRendererApi {
  getInitialState(): Promise<ReynoldsInitialState>;
  testConnection(): Promise<ReynoldsConnectionStatus>;
  selectWorkbook(): Promise<ReynoldsWorkbookInspection | null>;
  inspectWorkbook(path: string): Promise<ReynoldsWorkbookInspection>;
  selectOutputDirectory(defaultPath: string): Promise<string | null>;
  saveSettings(settings: ReynoldsSettings): Promise<ReynoldsSettings>;
  beginCalibration(): Promise<ReynoldsJobSnapshot>;
  captureCalibrationPoint(step: CalibrationPointStep): Promise<ReynoldsJobSnapshot>;
  resetCalibration(): Promise<ReynoldsJobSnapshot>;
  start(request: StartReynoldsJobRequest): Promise<ReynoldsJobSnapshot>;
  pause(): Promise<ReynoldsJobSnapshot>;
  resume(): Promise<ReynoldsJobSnapshot>;
  stop(): Promise<ReynoldsJobSnapshot>;
  openOutput(kind: "workbook" | "folder" | "audit"): Promise<{ ok: boolean; message?: string }>;
  snapshot(): Promise<ReynoldsJobSnapshot>;
  onSnapshot(listener: (snapshot: ReynoldsJobSnapshot) => void): () => void;
}

declare global {
  interface Window {
    reynoldsLookup: ReynoldsRendererApi;
  }
}
