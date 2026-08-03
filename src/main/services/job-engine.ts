import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  ActivityEntry,
  JobSnapshot,
  RecallResult,
  RecallSourceKind,
  RowError,
  StartJobRequest,
  WorkflowState,
} from "../../shared/contracts";
import { validateVin } from "../../shared/vin";
import { AttentionRequiredError, TransientLookupError, type RecallSourceAdapter } from "./browser";
import type { JobJournal, JobRecord } from "./journal";
import { JournalStore } from "./journal";
import { WorkbookService } from "./workbook";

const EMPTY_COUNTS = { total: 0, processed: 0, clear: 0, openRecall: 0, advanceNotice: 0, customerSatisfaction: 0, errors: 0, remaining: 0 };

function csv(value: string | number): string { return `"${String(value).replace(/"/g, '""')}"`; }

export interface JobEngineOptions {
  workbook: WorkbookService;
  journals: JournalStore;
  sources?: Partial<Record<RecallSourceKind, RecallSourceAdapter>>;
  source?: RecallSourceAdapter;
  diagnosticsPath: string;
  emit(snapshot: JobSnapshot): void;
  alert(message: string): void;
  isOnline(): boolean;
  delay?(milliseconds: number): Promise<void>;
}

export class JobEngine {
  private journal: JobJournal | null = null;
  private workflowState: WorkflowState = "Pending";
  private currentRecord: JobRecord | null = null;
  private lastVerifiedResult = "";
  private attentionMessage = "";
  private pauseRequested = false;
  private stopRequested = false;
  private runningLoop = false;
  private consecutiveSiteFailures = 0;
  private readonly delay: (milliseconds: number) => Promise<void>;
  private readonly customDelay: boolean;

  constructor(private readonly options: JobEngineOptions) {
    this.delay = options.delay ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.customDelay = Boolean(options.delay);
  }

  async initialize(): Promise<JobSnapshot> {
    this.journal = await this.options.journals.active();
    if (this.journal) {
      this.journal.status = "paused";
      this.workflowState = "Paused";
      this.addLog("warning", "An interrupted job is available to resume.");
      await this.options.journals.save(this.journal);
    }
    return this.snapshot();
  }

  snapshot(): JobSnapshot {
    if (!this.journal) return { status: "idle", workflowState: "Pending", updatedAt: new Date().toISOString(), counts: { ...EMPTY_COUNTS }, logs: [], canResumeInterrupted: false };
    const completed = this.journal.completed;
    const openRecall = completed.filter((item) => item.result.openRecalls.length > 0).length;
    const advanceNotice = completed.filter((item) => item.result.advanceNotices.length > 0).length;
    const customerSatisfaction = completed.filter((item) => (item.result.customerSatisfaction?.length ?? 0) > 0).length;
    const clear = completed.filter((item) => item.result.clear).length;
    const processedRows = new Set(completed.map((item) => item.row));
    const errorRows = new Set(this.journal.errors.filter((error) => !processedRows.has(error.row)).map((error) => error.row));
    const total = this.journal.records.length;
    const remaining = Math.max(0, total - processedRows.size - errorRows.size);
    const elapsedSeconds = Math.max(1, (Date.now() - Date.parse(this.journal.createdAt)) / 1000);
    const perCompleted = processedRows.size ? elapsedSeconds / processedRows.size : this.journal.request.pacing.delaySeconds;
    return {
      id: this.journal.id,
      status: this.journal.status === "needs-attention" ? "needs-attention" : this.journal.status,
      workflowState: this.workflowState,
      currentRow: this.currentRecord?.row,
      currentVin: this.currentRecord?.vin,
      lastVerifiedResult: this.lastVerifiedResult,
      outputPath: this.journal.outputPath,
      outputDirectory: path.dirname(this.journal.outputPath),
      errorReportPath: this.journal.errorReportPath,
      startedAt: this.journal.createdAt,
      updatedAt: this.journal.updatedAt,
      attentionMessage: this.attentionMessage || undefined,
      counts: { total, processed: processedRows.size, clear, openRecall, advanceNotice, customerSatisfaction, errors: errorRows.size, remaining },
      estimatedSecondsRemaining: Math.round((remaining + errorRows.size) * Math.max(perCompleted, this.journal.request.pacing.delaySeconds)),
      logs: this.journal.logs.slice(-300),
      canResumeInterrupted: this.journal.status === "paused" || this.journal.status === "needs-attention" || this.journal.status === "stopping",
    };
  }

  async start(request: StartJobRequest): Promise<JobSnapshot> {
    if (this.runningLoop || (this.journal && this.journal.status === "running")) throw new Error("A recall job is already running.");
    const inspection = await this.options.workbook.inspect(request.workbookPath);
    const sheet = inspection.sheets.find((candidate) => candidate.name === request.sheetName);
    if (!sheet?.mapping) throw new Error(sheet?.error ?? "The selected worksheet does not have the required headers.");
    if (request.recallSource === "ford" && !sheet.fordReady) throw new Error(sheet.fordError ?? "Ford mode requires a Customer Satisfaction column.");
    const existingResultCells = request.recallSource === "ford" ? sheet.existingFordResultCells : sheet.existingRecallCells;
    if (existingResultCells > 0 && !request.overwriteExisting) {
      throw new Error("Existing recall cells were detected. Explicitly confirm overwrite before starting.");
    }
    const records = await this.options.workbook.records(request.workbookPath, request.sheetName);
    if (!records.length) throw new Error("No VIN rows were found on the selected worksheet.");
    const selectedRecords = request.runMode === "test" ? records.slice(0, request.testLimit) : records;
    const { outputPath, errorReportPath } = await this.options.workbook.createOutput(request.workbookPath, request.outputDirectory);
    const now = new Date().toISOString();
    this.journal = {
      version: 1,
      id: randomUUID(),
      status: "running",
      createdAt: now,
      updatedAt: now,
      request,
      originalPath: request.workbookPath,
      outputPath,
      errorReportPath,
      records: selectedRecords,
      completed: [],
      errors: [],
      logs: [],
    };
    this.pauseRequested = false;
    this.stopRequested = false;
    this.attentionMessage = "";
    this.workflowState = "Pending";
    this.addLog("success", `${request.runMode === "test" ? `Test Mode (${selectedRecords.length} VINs)` : `Full run (${selectedRecords.length} VINs)`} started. The original workbook will remain untouched.`);
    await this.options.journals.save(this.journal);
    await this.writeErrorReport();
    this.emit();
    void this.runLoop();
    return this.snapshot();
  }

  async pause(): Promise<JobSnapshot> {
    if (!this.journal || this.journal.status !== "running") return this.snapshot();
    this.pauseRequested = true;
    this.addLog("info", this.currentRecord ? "Pause requested. The current VIN will finish its safe save first." : "Job paused.");
    if (!this.currentRecord) await this.finishPause(false);
    this.emit();
    return this.snapshot();
  }

  async stopAfterCurrent(): Promise<JobSnapshot> {
    if (!this.journal || this.journal.status !== "running") return this.snapshot();
    this.stopRequested = true;
    this.workflowState = "Stopping";
    this.journal.status = "stopping";
    this.addLog("warning", this.currentRecord ? "Stop requested. Processing will stop after the current VIN is saved." : "Processing stopped safely.");
    if (!this.currentRecord) await this.finishPause(true);
    this.emit();
    return this.snapshot();
  }

  async resume(): Promise<JobSnapshot> {
    if (!this.journal || !["paused", "needs-attention", "stopping"].includes(this.journal.status)) return this.snapshot();
    // A safety pause can become visible just before the previous loop finishes its
    // journal write. Let that loop fully release ownership before a resume starts.
    // Otherwise a fast Resume click can be lost because runLoop is still marked busy.
    await this.waitForLoopToSettle();
    this.pauseRequested = false;
    this.stopRequested = false;
    this.attentionMessage = "";
    this.journal.status = "running";
    this.workflowState = "Pending";
    if (this.journal.attentionRow !== undefined) {
      const attentionRow = this.journal.attentionRow;
      this.journal.errors = this.journal.errors.filter((error) => error.row !== attentionRow);
      delete this.journal.attentionRow;
      await this.writeErrorReport();
    }
    try {
      await this.options.workbook.recoverAtomic(this.journal.outputPath);
      await this.options.workbook.writeVerifiedResults(this.journal.outputPath, this.journal.request.sheetName, this.journal.completed, this.journal.request.overwriteExisting);
      const completedRows = new Set(this.journal.completed.map((item) => item.row));
      this.journal.errors = this.journal.errors.filter((error) => !completedRows.has(error.row));
      await this.writeErrorReport();
    } catch (error) {
      await this.requireAttention(`The output workbook could not be prepared for resume: ${this.message(error)}`);
      throw error;
    }
    this.addLog("success", "Job resumed from the first unfinished row.");
    await this.options.journals.save(this.journal);
    this.emit();
    void this.runLoop();
    return this.snapshot();
  }

  private async waitForLoopToSettle(): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (this.runningLoop && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (this.runningLoop) {
      throw new Error("The current VIN is still finishing its safe pause. Wait a moment, then choose Resume again.");
    }
  }

  async retryErrors(): Promise<JobSnapshot> {
    if (!this.journal || this.journal.status === "running") return this.snapshot();
    const unresolved = this.journal.errors.filter((error) => !this.journal!.completed.some((item) => item.row === error.row));
    if (!unresolved.length) return this.snapshot();
    this.addLog("info", `Retrying ${unresolved.length} unresolved VIN${unresolved.length === 1 ? "" : "s"}.`);
    this.journal.errors = [];
    await this.writeErrorReport();
    this.journal.status = "paused";
    await this.options.journals.save(this.journal);
    return this.resume();
  }

  async launchBrowser(kind: RecallSourceKind = "nhtsa"): Promise<{ ok: boolean; message: string }> {
    try {
      const activeKind = this.journal && this.journal.status !== "completed" ? this.journal.request.recallSource ?? "nhtsa" : kind;
      await this.sourceFor(activeKind).launch();
      return { ok: true, message: `Dedicated ${activeKind === "ford" ? "Ford" : "NHTSA"} browser connected.` };
    } catch (error) {
      return { ok: false, message: this.message(error) };
    }
  }

  private async runLoop(): Promise<void> {
    if (this.runningLoop || !this.journal) return;
    this.runningLoop = true;
    try {
      await this.activeSource().launch();
      while (this.journal.status === "running") {
        const completedRows = new Set(this.journal.completed.map((item) => item.row));
        const erroredRows = new Set(this.journal.errors.map((item) => item.row));
        const record = this.journal.records.find((item) => !completedRows.has(item.row) && !erroredRows.has(item.row));
        if (!record) break;
        this.currentRecord = record;
        await this.processRecord(record);
        this.currentRecord = null;
        if (this.pauseRequested || this.stopRequested) {
          await this.finishPause(this.stopRequested);
          return;
        }
        const more = this.journal.records.some((item) => !this.journal!.completed.some((done) => done.row === item.row) && !this.journal!.errors.some((failed) => failed.row === item.row));
        if (more && this.journal.status === "running") {
          this.workflowState = "Retry waiting";
          this.emit();
          await this.waitInterruptibly(this.journal.request.pacing.delaySeconds * 1000);
        }
      }
      if (this.journal.status === "running") {
        if (this.journal.errors.length) {
          await this.requireAttention(`${this.journal.errors.length} VIN${this.journal.errors.length === 1 ? " has" : "s have"} unresolved errors. Review details, then choose Retry Errors.`);
        } else {
          this.journal.status = "completed";
          this.workflowState = "Completed";
          this.addLog("success", "Run complete. Every selected VIN has a verified saved result.");
          await this.options.journals.save(this.journal);
          this.emit();
        }
      }
    } catch (error) {
      await this.requireAttention(this.message(error));
    } finally {
      this.currentRecord = null;
      this.runningLoop = false;
    }
  }

  private async processRecord(record: JobRecord): Promise<void> {
    if (!this.journal) return;
    this.workflowState = "Validating VIN";
    this.emit();
    const validation = validateVin(record.vin);
    if (!validation.valid) {
      await this.recordError(record, validation.reason, 1, false);
      return;
    }
    if (!this.options.isOnline()) {
      await this.requireAttention("Internet connection is unavailable. Reconnect, then choose Resume.");
      return;
    }
    let attempt = Math.max(0, ...this.journal.errors.filter((error) => error.row === record.row).map((error) => error.attempts));
    while (attempt < 3 && this.journal.status === "running") {
      attempt += 1;
      try {
        const source = this.activeSource();
        const result = await source.lookup(record.vin, {
          state: (state) => { this.workflowState = state; this.emit(); },
          log: (message, details) => { this.addLog("info", message, details); this.emit(); },
        });
        if (result.vin !== record.vin) throw new AttentionRequiredError("The recall source returned a VIN mismatch. Nothing was saved.", "layout");
        await this.saveSuccess(record, result);
        this.consecutiveSiteFailures = 0;
        return;
      } catch (error) {
        await this.captureFailure(record.row, attempt);
        if (error instanceof AttentionRequiredError) {
          await this.recordError(record, error.message, attempt, error.kind !== "layout");
          await this.requireAttention(error.message);
          await this.activeSource().bringToFront().catch(() => undefined);
          return;
        }
        const transient = error instanceof TransientLookupError;
        if (transient && attempt < 3) {
          this.consecutiveSiteFailures += 1;
          if (this.consecutiveSiteFailures >= 3) {
            await this.recordError(record, "Repeated site-wide lookup failures triggered the circuit breaker.", attempt, true);
            await this.requireAttention("Repeated site-wide failures triggered a safety pause. Wait before resuming.");
            return;
          }
          const cooldownSeconds = 15 * 2 ** (attempt - 1);
          this.workflowState = "Retry waiting";
          this.addLog("warning", `Row ${record.row} timed out or failed. Retrying after a ${cooldownSeconds}-second cooldown.`, this.message(error));
          this.emit();
          await this.waitInterruptibly(cooldownSeconds * 1000);
          if (this.journal.status !== "running") return;
          continue;
        }
        await this.recordError(record, this.message(error), attempt, transient);
        return;
      }
    }
  }

  private async saveSuccess(record: JobRecord, result: RecallResult): Promise<void> {
    if (!this.journal) return;
    this.workflowState = "Saving";
    this.emit();
    const completedAt = new Date().toISOString();
    const completed = this.journal.completed.filter((item) => item.row !== record.row);
    completed.push({ row: record.row, vin: record.vin, result, completedAt });
    await this.options.workbook.writeVerifiedResults(this.journal.outputPath, this.journal.request.sheetName, completed, this.journal.request.overwriteExisting);
    this.journal.completed = completed;
    this.journal.errors = this.journal.errors.filter((error) => error.row !== record.row);
    await this.options.journals.save(this.journal);
    await this.writeErrorReport();
    this.workflowState = result.clear ? "Clear" : "Completed";
    if (result.source === "ford") {
      const customerCount = result.customerSatisfaction?.length ?? 0;
      this.lastVerifiedResult = result.clear
        ? `${record.vin} · confirmed clear`
        : `${record.vin} · ${result.openRecalls.length} recall · ${result.advanceNotices.length} advance · ${customerCount} customer satisfaction`;
      this.addLog("success", result.clear
        ? `Row ${record.row}: Ford confirmed no applicable campaigns.`
        : `Row ${record.row}: verified and saved ${[result.openRecalls.length && `${result.openRecalls.length} recall`, result.advanceNotices.length && `${result.advanceNotices.length} advance`, customerCount && `${customerCount} customer satisfaction`].filter(Boolean).join(", ")} campaign${result.openRecalls.length + result.advanceNotices.length + customerCount === 1 ? "" : "s"}.`);
    } else {
      this.lastVerifiedResult = result.clear
        ? `${record.vin} · confirmed clear`
        : `${record.vin} · ${result.openRecalls.length} open · ${result.advanceNotices.length} advance`;
      this.addLog("success", result.clear
        ? `Row ${record.row}: NHTSA confirmed zero unrepaired recalls.`
        : `Row ${record.row}: verified and saved ${[result.openRecalls.length && `${result.openRecalls.length} open`, result.advanceNotices.length && `${result.advanceNotices.length} advance`].filter(Boolean).join(" and ")} recall result${result.openRecalls.length + result.advanceNotices.length === 1 ? "" : "s"}.`);
    }
    await this.options.journals.save(this.journal);
    this.emit();
  }

  private async recordError(record: JobRecord, reason: string, attempts: number, transient: boolean): Promise<void> {
    if (!this.journal) return;
    const error: RowError = { row: record.row, vin: record.vin, reason, attempts, timestamp: new Date().toISOString(), transient };
    this.journal.errors = this.journal.errors.filter((item) => item.row !== record.row);
    this.journal.errors.push(error);
    this.addLog("error", `Row ${record.row} needs attention.`, reason);
    await this.options.journals.save(this.journal);
    await this.writeErrorReport();
    this.emit();
  }

  private async requireAttention(message: string): Promise<void> {
    if (!this.journal) return;
    this.journal.status = "needs-attention";
    this.workflowState = "Needs attention";
    this.attentionMessage = message;
    if (this.currentRecord) this.journal.attentionRow = this.currentRecord.row;
    this.addLog("warning", message);
    this.options.alert(message);
    await this.options.journals.save(this.journal);
    this.emit();
  }

  private async finishPause(stopped: boolean): Promise<void> {
    if (!this.journal) return;
    this.journal.status = "paused";
    this.workflowState = "Paused";
    this.addLog("info", stopped ? "Stopped safely after the current VIN." : "Job paused safely.");
    await this.options.journals.save(this.journal);
    this.emit();
  }

  private async captureFailure(row: number, attempt: number): Promise<void> {
    const file = path.join(this.options.diagnosticsPath, `row-${row}-attempt-${attempt}-${Date.now()}.png`);
    await this.activeSource().screenshot(file).catch(() => undefined);
  }

  private async writeErrorReport(): Promise<void> {
    if (!this.journal) return;
    const header = ["spreadsheet row", "vin", "reason", "attempt count", "timestamp"].map(csv).join(",");
    const rows = this.journal.errors.map((error) => [error.row, error.vin, error.reason, error.attempts, error.timestamp].map(csv).join(","));
    const temp = `${this.journal.errorReportPath}.tmp`;
    await fs.writeFile(temp, [header, ...rows].join("\r\n"), "utf8");
    await fs.rename(temp, this.journal.errorReportPath).catch(async () => {
      await fs.rm(this.journal!.errorReportPath, { force: true });
      await fs.rename(temp, this.journal!.errorReportPath);
    });
  }

  private addLog(level: ActivityEntry["level"], message: string, details?: string): void {
    if (!this.journal) return;
    this.journal.logs.push({ id: randomUUID(), timestamp: new Date().toISOString(), level, message, details });
    if (this.journal.logs.length > 1000) this.journal.logs.splice(0, this.journal.logs.length - 1000);
  }

  private emit(): void { this.options.emit(this.snapshot()); }
  private message(error: unknown): string { return error instanceof Error ? error.message : String(error); }

  private sourceFor(kind: RecallSourceKind): RecallSourceAdapter {
    const source = this.options.sources?.[kind] ?? this.options.source;
    if (!source) throw new Error(`The ${kind === "ford" ? "Ford" : "NHTSA"} recall source is not configured.`);
    return source;
  }

  private activeSource(): RecallSourceAdapter {
    return this.sourceFor(this.journal?.request.recallSource ?? "nhtsa");
  }

  private async waitInterruptibly(milliseconds: number): Promise<void> {
    if (this.customDelay) {
      await this.delay(milliseconds);
      return;
    }
    const deadline = Date.now() + milliseconds;
    while (Date.now() < deadline && this.journal?.status === "running" && !this.pauseRequested && !this.stopRequested) {
      await this.delay(Math.min(250, deadline - Date.now()));
    }
  }
}
