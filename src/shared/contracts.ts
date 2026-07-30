export type WorkflowState =
  | "Pending"
  | "Validating VIN"
  | "Searching"
  | "Waiting for result"
  | "Verifying result VIN"
  | "Extracting"
  | "Classifying"
  | "Saving"
  | "Clear"
  | "Completed"
  | "Retry waiting"
  | "Needs attention"
  | "Paused"
  | "Stopping";

export type JobStatus = "idle" | "running" | "paused" | "stopping" | "completed" | "needs-attention";

export type RecallSourceKind = "nhtsa" | "ford";

export interface ColumnMapping {
  headerRow: number;
  vin: number;
  recalls: number;
  advanceNotice: number;
  customerSatisfaction?: number;
  location?: number;
  unitNumber?: number;
  model?: number;
  year?: number;
}

export interface SheetInspection {
  name: string;
  mapping: ColumnMapping | null;
  headerLabels: Record<string, string>;
  dataRows: number;
  validVins: number;
  invalidVins: number;
  existingRecallCells: number;
  existingFordResultCells: number;
  fordReady: boolean;
  fordError?: string;
  error?: string;
}

export interface WorkbookInspection {
  path: string;
  fileName: string;
  sheets: SheetInspection[];
}

export interface PacingSettings {
  mode: "safe" | "custom";
  delaySeconds: number;
}

export interface AppSettings {
  outputDirectory: string;
  sheetName: string;
  recallSource: RecallSourceKind;
  testLimit: 1 | 2 | 5 | 10;
  pacing: PacingSettings;
}

export interface StartJobRequest {
  workbookPath: string;
  sheetName: string;
  outputDirectory: string;
  recallSource: RecallSourceKind;
  runMode: "test" | "full";
  testLimit: 1 | 2 | 5 | 10;
  pacing: PacingSettings;
  overwriteExisting: boolean;
}

export interface RecallCard {
  manufacturerRecallNumber: string;
  recallStatus: string;
}

export interface RecallResult {
  vin: string;
  openRecalls: string[];
  advanceNotices: string[];
  customerSatisfaction?: string[];
  source?: RecallSourceKind;
  clear: boolean;
}

export interface RowError {
  row: number;
  vin: string;
  reason: string;
  attempts: number;
  timestamp: string;
  transient: boolean;
}

export interface ActivityEntry {
  id: string;
  timestamp: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
  details?: string;
}

export interface RunCounts {
  total: number;
  processed: number;
  clear: number;
  openRecall: number;
  advanceNotice: number;
  customerSatisfaction: number;
  errors: number;
  remaining: number;
}

export interface JobSnapshot {
  id?: string;
  status: JobStatus;
  workflowState: WorkflowState;
  currentRow?: number;
  currentVin?: string;
  lastVerifiedResult?: string;
  outputPath?: string;
  outputDirectory?: string;
  errorReportPath?: string;
  startedAt?: string;
  updatedAt: string;
  attentionMessage?: string;
  counts: RunCounts;
  estimatedSecondsRemaining?: number;
  logs: ActivityEntry[];
  canResumeInterrupted: boolean;
}

export interface AppInitialState {
  version: string;
  settings: AppSettings;
  snapshot: JobSnapshot;
}

export interface RendererApi {
  getInitialState(): Promise<AppInitialState>;
  selectWorkbook(): Promise<WorkbookInspection | null>;
  inspectWorkbook(path: string): Promise<WorkbookInspection>;
  selectOutputDirectory(defaultPath: string): Promise<string | null>;
  saveSettings(settings: AppSettings): Promise<void>;
  startJob(request: StartJobRequest): Promise<JobSnapshot>;
  pause(): Promise<JobSnapshot>;
  resume(): Promise<JobSnapshot>;
  resumeInterrupted(): Promise<JobSnapshot>;
  stopAfterCurrent(): Promise<JobSnapshot>;
  retryErrors(): Promise<JobSnapshot>;
  launchBrowser(source: RecallSourceKind): Promise<{ ok: boolean; message: string }>;
  openPath(kind: "output" | "folder" | "errors"): Promise<{ ok: boolean; message?: string }>;
  onSnapshot(listener: (snapshot: JobSnapshot) => void): () => void;
}

declare global {
  interface Window { recallAssistant: RendererApi; }
}
