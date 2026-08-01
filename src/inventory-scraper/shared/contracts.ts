export type InventorySiteStatus =
  | "waiting"
  | "discovering"
  | "processing"
  | "validating"
  | "complete"
  | "complete-with-warnings"
  | "no-ford-inventory"
  | "access-blocked"
  | "timed-out"
  | "failed"
  | "cancelled"
  | "manual-review";

export type InventoryJobStatus = "idle" | "running" | "cancelling" | "cancelled" | "completed";
export type InventoryMethod = "json-ld" | "structured-data" | "public-json" | "generic-card" | "detail-page";
export type VehicleCondition = "new" | "used" | "unknown";

export interface SubmittedWebsite {
  id: string;
  originalUrl: string;
  normalizedUrl: string;
  hostname: string;
  domainDuplicate: boolean;
  warnings: string[];
}

export interface RejectedWebsite {
  originalUrl: string;
  reason: string;
}

export interface WebsiteValidationResult {
  accepted: SubmittedWebsite[];
  rejected: RejectedWebsite[];
  duplicateUrls: string[];
}

export interface VehicleConflict {
  field: string;
  kept: string;
  rejected: string;
  keptSource: string;
  rejectedSource: string;
}

export interface InventoryVehicle {
  vin: string;
  year: number;
  make: "Ford";
  model: string;
  trim: string;
  stockNumber: string;
  condition: VehicleCondition;
  mileage: string;
  exteriorColor: string;
  interiorColor: string;
  price: string;
  bodyStyle: string;
  drivetrain: string;
  engine: string;
  transmission: string;
  dealershipName: string;
  submittedUrl: string;
  sourceUrl: string;
  sourceUrls: string[];
  collectedAt: string;
  method: InventoryMethod;
  confidence: "high" | "medium";
  warnings: string[];
  conflicts: VehicleConflict[];
  included: boolean;
}

export interface VehicleCandidate {
  vin?: unknown;
  year?: unknown;
  make?: unknown;
  model?: unknown;
  trim?: unknown;
  stockNumber?: unknown;
  condition?: unknown;
  mileage?: unknown;
  exteriorColor?: unknown;
  interiorColor?: unknown;
  price?: unknown;
  bodyStyle?: unknown;
  drivetrain?: unknown;
  engine?: unknown;
  transmission?: unknown;
  dealershipName?: unknown;
  submittedUrl: string;
  sourceUrl: string;
  collectedAt?: string;
  method: InventoryMethod;
}

export interface ExcludedVehicle {
  vinCandidate: string;
  year: string;
  make: string;
  model: string;
  dealershipName: string;
  submittedUrl: string;
  sourceUrl: string;
  reason: string;
  collectedAt: string;
}

export interface SiteProgress {
  id: string;
  submittedUrl: string;
  normalizedUrl: string;
  dealershipName: string;
  status: InventorySiteStatus;
  method?: InventoryMethod;
  pagesProcessed: number;
  reportedInventoryCount?: number;
  listingsDiscovered: number;
  validFordVins: number;
  excluded: number;
  duplicatesMerged: number;
  retryCount: number;
  warnings: string[];
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface InventoryActivityEntry {
  id: string;
  timestamp: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
  details?: string;
}

export interface InventoryCounts {
  websitesTotal: number;
  websitesCompleted: number;
  websitesWarning: number;
  websitesFailed: number;
  fordVehicles: number;
  validVins: number;
  duplicatesMerged: number;
  excluded: number;
}

export interface InventoryScrapeOptions {
  includeNew: boolean;
  includeUsed: boolean;
  maximumMinutesPerSite: number;
  retryFailedSites: boolean;
}

export interface InventorySettings extends InventoryScrapeOptions {
  outputDirectory: string;
  outputFileName: string;
}

export interface StartInventoryJobRequest {
  websites: SubmittedWebsite[];
  options: InventoryScrapeOptions;
}

export interface InventoryJobSnapshot {
  id?: string;
  status: InventoryJobStatus;
  currentSiteId?: string;
  currentDealership?: string;
  startedAt?: string;
  updatedAt: string;
  completedAt?: string;
  sites: SiteProgress[];
  vehicles: InventoryVehicle[];
  excluded: ExcludedVehicle[];
  counts: InventoryCounts;
  logs: InventoryActivityEntry[];
  incomplete: boolean;
  outputPath?: string;
  reportPath?: string;
  canResume: boolean;
}

export interface InventoryInitialState {
  settings: InventorySettings;
  snapshot: InventoryJobSnapshot;
}

export interface InventoryExportResult {
  outputPath: string;
  reportPath: string;
  vehiclesExported: number;
  dealerships: number;
  incomplete: boolean;
}

export interface InventoryRendererApi {
  getInitialState(): Promise<InventoryInitialState>;
  validateWebsites(values: string[]): Promise<WebsiteValidationResult>;
  importWebsites(): Promise<WebsiteValidationResult | null>;
  selectOutputDirectory(): Promise<string | null>;
  updateSettings(settings: Omit<InventorySettings, "outputDirectory">): Promise<InventorySettings>;
  start(request: StartInventoryJobRequest): Promise<InventoryJobSnapshot>;
  resume(): Promise<InventoryJobSnapshot>;
  cancel(): Promise<InventoryJobSnapshot>;
  retrySite(siteId: string): Promise<InventoryJobSnapshot>;
  setVehicleIncluded(vin: string, included: boolean): Promise<InventoryJobSnapshot>;
  exportWorkbook(fileName: string): Promise<InventoryExportResult>;
  openOutput(kind: "workbook" | "folder" | "report"): Promise<{ ok: boolean; message?: string }>;
  onSnapshot(listener: (snapshot: InventoryJobSnapshot) => void): () => void;
}

export interface InventoryJournalState {
  version: 1;
  request: StartInventoryJobRequest;
  snapshot: InventoryJobSnapshot;
}

declare global {
  interface Window {
    inventoryScraper: InventoryRendererApi;
  }
}
