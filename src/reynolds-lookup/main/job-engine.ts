import { randomUUID } from "node:crypto";
import type {
  ReynoldsActivityEntry, ReynoldsCompletedRow, ReynoldsCounts, ReynoldsInitialState, ReynoldsJobSnapshot,
  ReynoldsRowError, ReynoldsRowStatus, ReynoldsScreenProfile, ReynoldsSettings, ReynoldsWorkflowState, StartReynoldsJobRequest,
} from "../shared/contracts";
import { visualFingerprint } from "../shared/fingerprint";
import { maskVin } from "../shared/phone";
import { ReynoldsActionBudget, ReynoldsStateMachine } from "../shared/state-machine";
import { discoverReynoldsScreen, type ReynoldsLayoutRecognition } from "./auto-discovery";
import type { ReynoldsJournal, ReynoldsLockedTransaction } from "./journal";
import { ReynoldsJournalStore } from "./journal";
import type { PhoneAnalysis } from "../shared/phone";
import type { ReynoldsScreenDriver } from "./screen-driver";
import { ReynoldsSettingsStore } from "./settings";
import type { ReynoldsJobRecord } from "./workbook";
import { ReynoldsWorkbookService } from "./workbook";

const EMPTY_COUNTS: ReynoldsCounts = {
  totalRows: 0, eligible: 0, processed: 0, phonesFound: 0, noRecords: 0, foundWithoutPhone: 0,
  multipleResults: 0, skippedExisting: 0, blankVins: 0, invalidVins: 0, needsReview: 0, errors: 0, remaining: 0,
};

interface EngineDependencies {
  workbook: ReynoldsWorkbookService;
  journals: ReynoldsJournalStore;
  settings: ReynoldsSettingsStore;
  driver: ReynoldsScreenDriver;
  ocr: ReynoldsOcrEngine;
  emit(snapshot: ReynoldsJobSnapshot): void;
  alert(message: string): void;
}

export interface ReynoldsOcrEngine {
  recognizeText(image: Buffer): Promise<{ text: string; confidence: number }>;
  recognizeLayout(image: Buffer): Promise<ReynoldsLayoutRecognition>;
  recognizeVin(image: Buffer): Promise<{ text: string; confidence: number }>;
  recognizePhone(image: Buffer, minimumConfidence: number): Promise<PhoneAnalysis>;
  dispose(): Promise<void>;
}

class AttentionError extends Error {
  constructor(message: string, readonly status: ReynoldsRowStatus = "NEEDS_ATTENTION") { super(message); }
}

export function partitionReynoldsResumeErrors(errors: ReynoldsRowError[]): { retryable: ReynoldsRowError[]; retained: ReynoldsRowError[] } {
  return errors.reduce<{ retryable: ReynoldsRowError[]; retained: ReynoldsRowError[] }>((result, error) => {
    result[error.searchTriggerCount === 0 ? "retryable" : "retained"].push(error);
    return result;
  }, { retryable: [], retained: [] });
}

function delay(milliseconds: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }
function normalizedAnchor(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }

export function classifyReynoldsResultsText(value: string): "no-record" | "loading" | "result-grid" | "unknown" {
  const text = normalizedAnchor(value);
  if (text.includes("no records were found that match the search criteria")) return "no-record";
  if (text.includes("loading") || text.includes("searching")) return "loading";
  const hasStructuredGrid = text.includes("name") && text.includes("address") && text.includes("type") && (text.includes("zip code") || text.includes("email"));
  if (text.includes("phone") || hasStructuredGrid) return "result-grid";
  return "unknown";
}

export function reynoldsResultsHeaderBand(profile: ReynoldsScreenProfile): ReynoldsScreenProfile["resultsRegion"] {
  return {
    x: profile.resultsRegion.x,
    y: profile.resultsRegion.y,
    width: profile.resultsRegion.width,
    height: Math.min(profile.resultsRegion.height, 72),
  };
}

export function reynoldsVinTextRegion(profile: ReynoldsScreenProfile): ReynoldsScreenProfile["vinInputRegion"] {
  const horizontalInset = Math.min(6, Math.floor(profile.vinInputRegion.width / 10));
  const verticalInset = Math.min(3, Math.floor(profile.vinInputRegion.height / 6));
  return {
    x: profile.vinInputRegion.x + horizontalInset,
    y: profile.vinInputRegion.y + verticalInset,
    width: Math.max(1, profile.vinInputRegion.width - horizontalInset * 2),
    height: Math.max(1, profile.vinInputRegion.height - verticalInset * 2),
  };
}

export function hasVerifiedVinRecognition(expectedVin: string, samples: Array<{ text: string; confidence: number }>): boolean {
  const exact = samples.filter((sample) => sample.text === expectedVin);
  return exact.some((sample) => sample.confidence >= 65) || exact.length >= 2;
}

export const VIN_SETTLE_SCHEDULE_MS = [500, 350, 450, 650] as const;

interface EnteredVinVerification {
  wait(milliseconds: number): Promise<void>;
  readAccessibleValue(): Promise<string | undefined>;
  readOcr(): Promise<{ text: string; confidence: number }>;
  onReading?(): void;
}

export async function verifyEnteredVin(
  expectedVin: string,
  verification: EnteredVinVerification,
  schedule: readonly number[] = VIN_SETTLE_SCHEDULE_MS,
): Promise<boolean> {
  const ocrSamples: Array<{ text: string; confidence: number }> = [];
  let exactAccessibleReads = 0;
  for (const waitMs of schedule) {
    await verification.wait(waitMs);
    verification.onReading?.();
    const accessibleValue = await verification.readAccessibleValue().catch(() => undefined);
    exactAccessibleReads = accessibleValue === expectedVin ? exactAccessibleReads + 1 : 0;
    if (exactAccessibleReads >= 2) return true;
    const recognized = await verification.readOcr();
    ocrSamples.push(recognized);
    if (hasVerifiedVinRecognition(expectedVin, ocrSamples)) return true;
  }
  return false;
}

export class ReynoldsJobEngine {
  private readonly machine = new ReynoldsStateMachine();
  private journal?: ReynoldsJournal;
  private settingsValue?: ReynoldsSettings;
  private running?: Promise<void>;
  private pauseRequested = false;
  private stopRequested = false;
  private snapshotValue: ReynoldsJobSnapshot = {
    status: "idle", workflowState: "IDLE", updatedAt: new Date().toISOString(), searchTriggerCount: 0,
    ocrStatus: "idle", counts: { ...EMPTY_COUNTS }, logs: [], canResume: false,
    connection: { supported: process.platform === "win32", connected: false, message: process.platform === "win32" ? "Open Reynolds on Search Customers and Vehicles. Connection is automatic." : "Reynolds Phone Lookup requires Windows." },
  };

  constructor(private readonly dependencies: EngineDependencies) {}

  async initialize(): Promise<void> {
    this.settingsValue = await this.dependencies.settings.load();
    const active = await this.dependencies.journals.active();
    if (!active) return;
    this.journal = active;
    this.snapshotValue = {
      ...this.snapshotValue,
      id: active.id,
      status: active.status === "needs-attention" ? "needs-attention" : "paused",
      workflowState: active.lockedTransaction?.workflowState ?? "PAUSED",
      currentRow: active.lockedTransaction?.row,
      currentVin: active.lockedTransaction?.vin,
      searchTriggerCount: active.lockedTransaction?.searchTriggerCount ?? 0,
      outputPath: active.outputPath,
      outputDirectory: active.request.outputDirectory,
      auditReportPath: active.auditReportPath,
      counts: active.counts,
      logs: active.logs,
      attentionMessage: active.lockedTransaction ? "An interrupted Reynolds transaction is unresolved. Resume will record it for review without repeating Search." : "An interrupted Reynolds job is ready to resume safely.",
      canResume: true,
    };
  }

  async initialState(): Promise<ReynoldsInitialState> {
    return { settings: this.settingsValue ?? await this.dependencies.settings.load(), snapshot: this.snapshot() };
  }

  snapshot(): ReynoldsJobSnapshot { return structuredClone(this.snapshotValue); }

  async saveSettings(value: ReynoldsSettings): Promise<ReynoldsSettings> {
    if (this.snapshotValue.status === "running" || this.snapshotValue.status === "stopping") throw new Error("Reynolds settings cannot change during an active run.");
    this.settingsValue = await this.dependencies.settings.save(value);
    return this.settingsValue;
  }

  async testConnection(): Promise<ReynoldsJobSnapshot> {
    await this.connectAutomatically(false);
    return this.snapshot();
  }

  async start(request: StartReynoldsJobRequest): Promise<ReynoldsJobSnapshot> {
    if (this.running || this.snapshotValue.status === "running") throw new Error("A Reynolds job is already running.");
    if (process.platform !== "win32") throw new Error("Reynolds Phone Lookup requires Windows.");
    const profile = await this.connectAutomatically(true);
    const settings = this.settingsValue ?? await this.dependencies.settings.load();
    const connection = this.snapshotValue.connection;
    const inspection = await this.dependencies.workbook.inspect(request.workbookPath);
    const selectedSheet = inspection.sheets.find((sheet) => sheet.name === request.sheetName);
    if (!selectedSheet?.mapping) throw new Error(selectedSheet?.error ?? "The selected worksheet does not contain VIN and PHONE NUMBER headers.");
    const allRecords = await this.dependencies.workbook.records(request.workbookPath, request.sheetName);
    const candidates = allRecords.filter((record) => record.valid && (request.overwriteExisting || !record.existingPhone));
    const limit = request.mode === "one" ? 1 : request.mode === "five" ? 5 : Number.POSITIVE_INFINITY;
    const selectedVins = new Set(candidates.slice(0, limit).map((record) => `${record.row}:${record.vin}`));
    const records = request.mode === "full" ? allRecords : allRecords.filter((record) => !record.valid || record.existingPhone || selectedVins.has(`${record.row}:${record.vin}`));
    const output = await this.dependencies.workbook.createOutput(request.workbookPath, request.outputDirectory);
    const counts: ReynoldsCounts = {
      ...EMPTY_COUNTS,
      totalRows: selectedSheet.totalRows,
      eligible: Math.min(candidates.length, limit),
      blankVins: selectedSheet.blankVins,
      invalidVins: records.filter((record) => !record.valid).length,
      skippedExisting: records.filter((record) => record.valid && record.existingPhone && !request.overwriteExisting).length,
      remaining: Math.min(candidates.length, limit),
    };
    const now = new Date().toISOString();
    this.journal = {
      version: 1, id: randomUUID(), status: "running", createdAt: now, updatedAt: now, request,
      sourceWorkbookPath: request.workbookPath, outputPath: output.outputPath, auditReportPath: output.auditReportPath,
      records, completed: [], errors: [], logs: [], counts, screenProfileId: profile.id,
    };
    this.pauseRequested = false; this.stopRequested = false; this.machine.restore("READY");
    this.snapshotValue = {
      id: this.journal.id, status: "running", workflowState: "READY", updatedAt: now, searchTriggerCount: 0,
      ocrStatus: "idle", outputPath: output.outputPath, outputDirectory: request.outputDirectory, auditReportPath: output.auditReportPath,
      counts, logs: [], canResume: false, connection,
    };
    this.log("success", `${request.mode === "full" ? "Full" : request.mode === "five" ? "Five-VIN" : "One-VIN"} Reynolds run started.`, "The source workbook remains untouched. Search is limited to one normal activation per locked VIN.");
    await this.saveProgress();
    this.running = this.run(settings).finally(() => { this.running = undefined; });
    return this.snapshot();
  }

  async pause(): Promise<ReynoldsJobSnapshot> {
    if (this.snapshotValue.status !== "running") return this.snapshot();
    this.pauseRequested = true;
    this.log("warning", "Pause requested. The current VIN will reach a safe saved state first.");
    return this.snapshot();
  }

  async stop(): Promise<ReynoldsJobSnapshot> {
    if (this.snapshotValue.status !== "running" && this.snapshotValue.status !== "paused" && this.snapshotValue.status !== "needs-attention") return this.snapshot();
    this.stopRequested = true; this.pauseRequested = false;
    this.snapshotValue.status = "stopping";
    this.log("warning", "Safe stop requested. No new VIN will start.");
    if (!this.running) await this.finishStop();
    return this.snapshot();
  }

  async resume(): Promise<ReynoldsJobSnapshot> {
    if (this.running) return this.snapshot();
    if (!this.journal) this.journal = await this.dependencies.journals.active() ?? undefined;
    if (!this.journal) throw new Error("No interrupted Reynolds job is available.");
    const profile = await this.connectAutomatically(true);
    const settings = this.settingsValue ?? await this.dependencies.settings.load();
    if (this.journal.lockedTransaction) {
      const locked = this.journal.lockedTransaction;
      this.recordError(locked.row, locked.vin, "NEEDS_ATTENTION", "The application closed during an active Reynolds transaction. Search was not repeated; the row was preserved for review.", locked.searchTriggerCount);
      this.journal.lockedTransaction = undefined;
    }
    const resumeErrors = partitionReynoldsResumeErrors(this.journal.errors);
    if (resumeErrors.retryable.length > 0) {
      this.journal.errors = resumeErrors.retained;
      this.recalculateCounts();
      this.log("info", `${resumeErrors.retryable.length} unsearched row${resumeErrors.retryable.length === 1 ? "" : "s"} returned to the queue.`, "Only rows with a verified Search count of zero are eligible for this safe retry.");
    }
    this.journal.screenProfileId = profile.id;
    const connection = this.snapshotValue.connection;
    this.pauseRequested = false; this.stopRequested = false; this.journal.status = "running"; this.machine.restore("READY");
    this.snapshotValue = { ...this.snapshotValue, status: "running", workflowState: "READY", attentionMessage: undefined, canResume: false, connection };
    this.log("success", "Reynolds run resumed safely.", "Any interrupted active VIN was retained for review without an automatic second Search.");
    await this.saveProgress();
    this.running = this.run(settings).finally(() => { this.running = undefined; });
    return this.snapshot();
  }

  async dispose(): Promise<void> {
    this.stopRequested = true;
    await this.running?.catch(() => undefined);
    await Promise.allSettled([this.dependencies.driver.dispose(), this.dependencies.ocr.dispose()]);
  }

  private async run(settings: ReynoldsSettings): Promise<void> {
    if (!this.journal || !settings.screenProfile) return;
    try {
      this.transition("PREFLIGHT");
      await this.verifyScreen(settings);
      this.transition("LOAD_ROW");
      const finished = new Set([...this.journal.completed.map((item) => item.row), ...this.journal.errors.map((item) => item.row)]);
      for (const record of this.journal.records) {
        if (finished.has(record.row)) continue;
        if (this.stopRequested) break;
        if (this.pauseRequested) { await this.finishPause(); return; }
        this.transition("VALIDATE_ROW");
        if (!record.valid) {
          this.completeNonSearch(record, "INVALID_VIN", record.invalidReason ?? "Invalid VIN.");
          await this.saveProgress(); this.transition("LOAD_ROW"); continue;
        }
        if (record.existingPhone && !this.journal.request.overwriteExisting) {
          this.completeNonSearch(record, "SKIPPED_EXISTING", "Existing phone number preserved.");
          await this.saveProgress(); this.transition("LOAD_ROW"); continue;
        }
        if (this.journal.request.mode !== "full" && this.searchedRows() >= (this.journal.request.mode === "one" ? 1 : 5)) break;
        try { await this.processRecord(record, settings); }
        catch (error) {
          const attention = error instanceof AttentionError ? error : new AttentionError(error instanceof Error ? error.message : String(error), "ERROR");
          await this.pauseForAttention(record, attention); return;
        }
        if (this.stopRequested) break;
        if (this.pauseRequested) { await this.finishPause(); return; }
        this.transition("LOAD_ROW");
      }
      if (this.stopRequested) { await this.finishStop(); return; }
      this.transition("COMPLETE"); this.journal.status = "completed";
      this.snapshotValue.status = "completed"; this.snapshotValue.canResume = false;
      this.log("success", "Reynolds Phone Lookup run completed.", this.journal.errors.length ? "Some rows remain in the sanitized audit report for review." : "All selected eligible VINs reached a verified terminal state.");
      await this.saveProgress();
    } catch (error) {
      const current = this.journal.lockedTransaction;
      const record = current ? this.journal.records.find((item) => item.row === current.row) : undefined;
      if (record) await this.pauseForAttention(record, new AttentionError(error instanceof Error ? error.message : String(error)));
      else {
        this.snapshotValue.status = "needs-attention"; this.snapshotValue.attentionMessage = error instanceof Error ? error.message : String(error); this.snapshotValue.canResume = true;
        this.journal.status = "needs-attention"; this.log("error", "Reynolds run paused before a VIN was entered.", this.snapshotValue.attentionMessage); await this.saveProgress();
      }
    }
  }

  private async processRecord(record: ReynoldsJobRecord, settings: ReynoldsSettings): Promise<void> {
    const profile = settings.screenProfile!;
    this.transition("LOCK_TRANSACTION");
    const transaction: ReynoldsLockedTransaction = {
      transactionId: randomUUID(), row: record.row, vin: record.vin, worksheetName: this.journal!.request.sheetName,
      outputPath: this.journal!.outputPath, searchTriggerCount: 0, workflowState: "LOCK_TRANSACTION", startedAt: new Date().toISOString(),
    };
    this.journal!.lockedTransaction = transaction;
    this.snapshotValue.currentRow = record.row; this.snapshotValue.currentVin = record.vin; this.snapshotValue.searchTriggerCount = 0;
    await this.saveProgress();
    await this.dependencies.workbook.verifyLockedRow(this.journal!.outputPath, this.journal!.request.sheetName, record.row, record.vin);
    await this.dependencies.driver.beginTransaction(profile);
    this.transition("VERIFY_REYNOLDS"); await this.verifyScreen(settings);
    const budget = new ReynoldsActionBudget();
    let entered = false;
    for (let attempt = 1; attempt <= settings.maximumVinEntryRetries; attempt += 1) {
      if (attempt > 1) await delay(750);
      if (attempt === 1) this.transition("FOCUS_VIN_FIELD");
      this.transition("ENTER_VIN"); await this.dependencies.driver.replaceVin(profile, record.vin, budget);
      this.transition("VERIFY_ENTERED_VIN");
      entered = await verifyEnteredVin(record.vin, {
        wait: delay,
        readAccessibleValue: () => this.dependencies.driver.readVinValue(profile),
        readOcr: async () => this.dependencies.ocr.recognizeVin(
          await this.dependencies.driver.capture(profile, reynoldsVinTextRegion(profile)),
        ),
        onReading: () => { this.snapshotValue.ocrStatus = "reading"; this.emit(); },
      });
      if (entered) break;
    }
    if (!entered) throw new AttentionError("The VIN field could not be visually verified. Search was not activated.");
    this.snapshotValue.ocrStatus = "verified";
    this.transition("CAPTURE_RESULT_BASELINE");
    const baselineImage = await this.dependencies.driver.capture(profile, profile.resultsRegion);
    transaction.previousResultFingerprint = visualFingerprint(baselineImage);
    transaction.workflowState = "CAPTURE_RESULT_BASELINE";
    transaction.searchTriggerCount = 1; this.snapshotValue.searchTriggerCount = 1;
    await this.saveProgress();
    this.transition("TRIGGER_SEARCH");
    await this.dependencies.driver.triggerSearch(profile, budget, false);
    this.transition("WAIT_FOR_RESULT");
    const result = await this.waitForResult(record, settings, budget, transaction.previousResultFingerprint);
    if (result.kind === "no-record") {
      this.transition("NO_RECORD");
      this.transition("SAVE");
      this.recordCompleted(record, "NO_RECORD", false, transaction.searchTriggerCount);
    } else {
      this.transition("RESULT_FOUND"); this.transition("READ_PHONE_REGION");
      this.snapshotValue.ocrStatus = "reading"; this.emit();
      const phone = await this.dependencies.ocr.recognizePhone(await this.dependencies.driver.capture(profile, profile.phoneDataRegion), settings.minimumOcrConfidence);
      this.transition("VALIDATE_PHONE");
      if (phone.status === "FOUND_NO_PHONE") {
        this.transition("FOUND_NO_PHONE"); this.transition("SAVE");
        this.recordCompleted(record, "FOUND_NO_PHONE", false, transaction.searchTriggerCount, phone.confidence);
      } else if (phone.status === "PHONE_UNREADABLE" || phone.status === "PHONE_AMBIGUOUS") {
        throw new AttentionError(phone.reason, phone.status);
      } else {
        if (!("phone" in phone)) throw new AttentionError("The local phone result was not safe to write.", "PHONE_UNREADABLE");
        this.transition("VERIFY_WORKBOOK_ROW");
        const verified = await this.dependencies.workbook.verifyLockedRow(this.journal!.outputPath, this.journal!.request.sheetName, record.row, record.vin);
        if (verified.existingPhone && verified.existingPhone !== phone.phone && !this.journal!.request.overwriteExisting) {
          this.transition("SYNC_ERROR"); throw new AttentionError(`Workbook row ${record.row} gained existing phone data before the save. Nothing was written.`, "SYNC_ERROR");
        }
        this.transition("WRITE_PHONE");
        await this.dependencies.workbook.writePhoneAtomic(this.journal!.outputPath, this.journal!.request.sheetName, record.row, record.vin, phone.phone, this.journal!.request.overwriteExisting);
        this.transition("SAVE");
        this.recordCompleted(record, phone.status, true, transaction.searchTriggerCount, phone.confidence, phone.maskedPhone, phone.multipleResults, phone.visualRowIndex);
      }
    }
    this.dependencies.driver.finishPassiveTransaction();
    this.journal!.lockedTransaction = undefined;
    this.transition("COMPLETE_ROW");
    await this.saveProgress();
    // Let Reynolds finish its own asynchronous field/result housekeeping before
    // the next row receives focus. This preserves one browser/session-style flow.
    await delay(700);
  }

  private async waitForResult(record: ReynoldsJobRecord, settings: ReynoldsSettings, budget: ReynoldsActionBudget, baseline: string): Promise<{ kind: "no-record" | "result" }> {
    const profile = settings.screenProfile!;
    let lastFingerprint = "", stable = 0, changed = false;
    const deadline = Date.now() + settings.resultTimeoutMs;
    while (Date.now() < deadline) {
      await delay(settings.pollIntervalMs);
      const image = await this.dependencies.driver.capture(profile, profile.resultsRegion);
      const fingerprint = visualFingerprint(image);
      changed ||= fingerprint !== baseline;
      stable = fingerprint === lastFingerprint ? stable + 1 : 1;
      lastFingerprint = fingerprint;
      if (!changed || stable < settings.stableConfirmations) continue;
      const recognized = await this.dependencies.ocr.recognizeText(image);
      const resultState = classifyReynoldsResultsText(recognized.text);
      if (resultState === "no-record") return { kind: "no-record" };
      if (resultState === "loading") continue;
      // The full customer-results crop gives Tesseract enough surrounding text to
      // recognize the small Phone header reliably. A tiny header-only crop caused
      // false failures on the real Reynolds workstation even after discovery had
      // correctly found the Phone/Type column boundary.
      if (resultState === "result-grid") return { kind: "result" };
      const headerState = classifyReynoldsResultsText((await this.dependencies.ocr.recognizeText(
        await this.dependencies.driver.capture(profile, reynoldsResultsHeaderBand(profile)),
      )).text);
      if (headerState === "result-grid") return { kind: "result" };
    }
    if (!changed && this.journal!.lockedTransaction?.searchTriggerCount === 1) {
      const vin = await this.dependencies.ocr.recognizeVin(await this.dependencies.driver.capture(profile, reynoldsVinTextRegion(profile)));
      if (vin.text !== record.vin) throw new AttentionError("The Reynolds VIN field changed before the exceptional retry. Search was not repeated.");
      await this.verifyScreen(settings);
      this.transition("RETRY_SEARCH");
      this.journal!.lockedTransaction.searchTriggerCount = 2; this.snapshotValue.searchTriggerCount = 2;
      await this.saveProgress();
      await this.dependencies.driver.triggerSearch(profile, budget, true);
      this.transition("WAIT_FOR_RESULT");
      const retryDeadline = Date.now() + settings.resultTimeoutMs;
      lastFingerprint = ""; stable = 0;
      while (Date.now() < retryDeadline) {
        await delay(settings.pollIntervalMs);
        const image = await this.dependencies.driver.capture(profile, profile.resultsRegion);
        const fingerprint = visualFingerprint(image);
        const retryChanged = fingerprint !== baseline;
        stable = fingerprint === lastFingerprint ? stable + 1 : 1; lastFingerprint = fingerprint;
        if (!retryChanged || stable < settings.stableConfirmations) continue;
        const resultState = classifyReynoldsResultsText((await this.dependencies.ocr.recognizeText(image)).text);
        if (resultState === "no-record") return { kind: "no-record" };
        if (resultState === "loading") continue;
        if (resultState === "result-grid") return { kind: "result" };
        const headerState = classifyReynoldsResultsText((await this.dependencies.ocr.recognizeText(
          await this.dependencies.driver.capture(profile, reynoldsResultsHeaderBand(profile)),
        )).text);
        if (headerState === "result-grid") return { kind: "result" };
      }
    }
    throw new AttentionError("Reynolds did not reach a stable recognized result. The VIN was not searched again beyond the one permitted exceptional retry.");
  }

  private async connectAutomatically(required: true): Promise<ReynoldsScreenProfile>;
  private async connectAutomatically(required: false): Promise<ReynoldsScreenProfile | undefined>;
  private async connectAutomatically(required: boolean): Promise<ReynoldsScreenProfile | undefined> {
    const connection = await this.dependencies.driver.testConnection();
    if (!connection.connected || !connection.windowTitle || !connection.clientWidth || !connection.clientHeight || !connection.dpi) {
      this.snapshotValue.connection = connection;
      this.snapshotValue.ocrStatus = "idle";
      this.emit();
      if (required) throw new Error(connection.message);
      return undefined;
    }
    this.snapshotValue.connection = { ...connection, connected: false, layoutReady: false, message: "Reynolds found. Locating the VIN field and Phone column automatically..." };
    this.snapshotValue.ocrStatus = "loading";
    this.emit();
    try {
      let profile: ReynoldsScreenProfile | undefined;
      let discoveryError: unknown;
      for (let attempt = 0; attempt < 2 && !profile; attempt += 1) {
        if (attempt > 0) await delay(500);
        const image = await this.dependencies.driver.captureClient();
        const [layout, automationElements] = await Promise.all([
          this.dependencies.ocr.recognizeLayout(image),
          this.dependencies.driver.automationElements(),
        ]);
        try {
          profile = discoverReynoldsScreen({
            windowTitle: connection.windowTitle,
            clientWidth: connection.clientWidth,
            clientHeight: connection.clientHeight,
            dpi: connection.dpi,
            layout,
            automationElements,
          });
        } catch (error) {
          discoveryError = error;
        }
      }
      if (!profile) throw discoveryError ?? new Error("The Reynolds screen could not be located automatically.");
      const settings = this.settingsValue ?? await this.dependencies.settings.load();
      this.settingsValue = await this.dependencies.settings.save({ ...settings, screenProfile: profile });
      this.snapshotValue.connection = {
        ...connection,
        connected: true,
        layoutReady: true,
        locator: profile.vinLocator,
        message: `Connected automatically. VIN and Phone areas found using ${profile.vinLocator === "accessibility" ? "Windows accessibility" : "visual screen anchors"}.`,
      };
      this.snapshotValue.ocrStatus = "verified";
      this.emit();
      return profile;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.snapshotValue.connection = { ...connection, connected: false, layoutReady: false, message };
      this.snapshotValue.ocrStatus = "unreadable";
      this.emit();
      if (required) throw new Error(message);
      return undefined;
    }
  }

  private async verifyScreen(settings: ReynoldsSettings): Promise<void> {
    const profile = settings.screenProfile!;
    const connection = await this.dependencies.driver.testConnection(profile);
    if (!connection.connected) throw new AttentionError(connection.message);
    const [indicator, pageTitle, resultsGrid] = await Promise.all([
      this.dependencies.ocr.recognizeText(await this.dependencies.driver.capture(profile, profile.connectionRegion)),
      this.dependencies.ocr.recognizeText(await this.dependencies.driver.capture(profile, profile.pageTitleRegion)),
      this.dependencies.ocr.recognizeText(await this.dependencies.driver.capture(profile, reynoldsResultsHeaderBand(profile))),
    ]);
    const connectionText = normalizedAnchor(`${connection.windowTitle ?? ""} ${indicator.text}`), titleText = normalizedAnchor(pageTitle.text), resultsState = classifyReynoldsResultsText(resultsGrid.text);
    const connectionReady = connectionText.includes("svc") && connectionText.includes("no appointment read") && connectionText.includes("era") && connectionText.includes("ignite") && /(?:01 01|0101)/.test(connectionText);
    if (!connectionReady) throw new AttentionError("The expected (SVC - No Appointment Read) - ERA - IGNITE - 01/01 indicator was not visually confirmed.");
    if (!titleText.includes("search customers and vehicles")) throw new AttentionError("Search Customers and Vehicles was not visually confirmed. No Reynolds input was sent.");
    if (resultsState !== "result-grid" && resultsState !== "no-record") throw new AttentionError("The automatically located customer-results grid was not visually confirmed. No Reynolds input was sent.");
  }

  private completeNonSearch(record: ReynoldsJobRecord, status: ReynoldsRowStatus, reason: string): void {
    this.recordCompleted(record, status, false, 0);
    this.log(status === "INVALID_VIN" ? "warning" : "info", `Row ${record.row}: ${reason}`);
    this.transition("COMPLETE_ROW");
  }

  private recordCompleted(record: ReynoldsJobRecord, status: ReynoldsRowStatus, phoneFound: boolean, searchTriggerCount: number, ocrConfidence?: number, maskedPhone?: string, multipleResults?: boolean, visualRowIndex?: number): void {
    const item: ReynoldsCompletedRow = { row: record.row, vin: record.vin, status, phoneFound, searchTriggerCount, ocrConfidence, maskedPhone, multipleResults, visualRowIndex, completedAt: new Date().toISOString() };
    this.journal!.completed.push(item);
    this.snapshotValue.lastCompletedResult = `Row ${record.row} · ${status}${maskedPhone ? ` · ${maskedPhone}` : ""}`;
    this.recalculateCounts();
    this.log(phoneFound ? "success" : "info", phoneFound ? `Row ${record.row} saved a verified phone number.` : `Row ${record.row} completed as ${status}.`, maskedPhone ? `Stored result ${maskedPhone}; Search count ${searchTriggerCount}.` : `Search count ${searchTriggerCount}.`);
  }

  private recordError(row: number, vin: string, status: ReynoldsRowStatus, reason: string, searchTriggerCount: number): void {
    const existing = this.journal!.errors.find((item) => item.row === row);
    if (existing) return;
    const item: ReynoldsRowError = { row, maskedVin: maskVin(vin), status, reason, searchTriggerCount, timestamp: new Date().toISOString() };
    this.journal!.errors.push(item); this.recalculateCounts();
  }

  private async pauseForAttention(record: ReynoldsJobRecord, error: AttentionError): Promise<void> {
    const searchCount = this.journal!.lockedTransaction?.searchTriggerCount ?? 0;
    this.recordError(record.row, record.vin, error.status, error.message, searchCount);
    this.journal!.lockedTransaction = undefined;
    this.dependencies.driver.finishPassiveTransaction();
    this.machine.restore("NEEDS_ATTENTION");
    this.snapshotValue.status = "needs-attention"; this.snapshotValue.workflowState = "NEEDS_ATTENTION";
    this.snapshotValue.attentionMessage = error.message; this.snapshotValue.canResume = true; this.snapshotValue.ocrStatus = error.status.includes("PHONE") ? "unreadable" : this.snapshotValue.ocrStatus;
    this.journal!.status = "needs-attention";
    this.log("error", `Row ${record.row} needs attention.`, error.message);
    await this.saveProgress(); this.dependencies.alert(error.message);
  }

  private async finishPause(): Promise<void> {
    this.machine.restore("PAUSED"); this.snapshotValue.status = "paused"; this.snapshotValue.workflowState = "PAUSED"; this.snapshotValue.canResume = true;
    this.journal!.status = "paused"; this.log("warning", "Reynolds run paused at a safe saved point."); await this.saveProgress();
  }

  private async finishStop(): Promise<void> {
    this.machine.restore("STOPPED"); this.snapshotValue.status = "stopped"; this.snapshotValue.workflowState = "STOPPED"; this.snapshotValue.canResume = false;
    if (this.journal) { this.journal.status = "stopped"; this.journal.lockedTransaction = undefined; this.log("warning", "Reynolds run stopped safely. Reynolds was left on its current screen."); await this.saveProgress(); }
  }

  private recalculateCounts(): void {
    if (!this.journal) return;
    const completed = this.journal.completed;
    const searched = completed.filter((item) => item.searchTriggerCount > 0).length + this.journal.errors.filter((item) => item.searchTriggerCount > 0).length;
    this.journal.counts = {
      ...this.journal.counts,
      processed: completed.length + this.journal.errors.length,
      phonesFound: completed.filter((item) => item.phoneFound).length,
      noRecords: completed.filter((item) => item.status === "NO_RECORD").length,
      foundWithoutPhone: completed.filter((item) => item.status === "FOUND_NO_PHONE").length,
      multipleResults: completed.filter((item) => item.multipleResults).length,
      needsReview: this.journal.errors.filter((item) => item.status !== "ERROR").length,
      errors: this.journal.errors.length,
      remaining: Math.max(0, this.journal.counts.eligible - searched),
    };
    this.snapshotValue.counts = this.journal.counts;
  }

  private searchedRows(): number { return this.journal!.completed.filter((item) => item.searchTriggerCount > 0).length + this.journal!.errors.filter((item) => item.searchTriggerCount > 0).length; }

  private transition(next: ReynoldsWorkflowState): void {
    this.machine.transition(next); this.snapshotValue.workflowState = next;
    if (this.journal?.lockedTransaction) { this.journal.lockedTransaction.workflowState = next; }
    this.emit();
  }

  private log(level: ReynoldsActivityEntry["level"], message: string, details?: string): void {
    const entry: ReynoldsActivityEntry = { id: randomUUID(), timestamp: new Date().toISOString(), level, message, details };
    this.snapshotValue.logs = [...this.snapshotValue.logs, entry].slice(-500);
    if (this.journal) this.journal.logs = this.snapshotValue.logs;
    this.emit();
  }

  private emit(): void { this.touch(); this.dependencies.emit(this.snapshot()); }
  private touch(): void { this.snapshotValue.updatedAt = new Date().toISOString(); }
  private async saveProgress(): Promise<void> {
    if (!this.journal) return;
    this.recalculateCounts();
    await this.dependencies.journals.save(this.journal);
    await this.dependencies.workbook.writeAudit(this.journal.auditReportPath, this.journal.completed, this.journal.errors);
    this.emit();
  }
}
