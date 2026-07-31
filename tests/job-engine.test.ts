import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobSnapshot, RecallResult, StartJobRequest, WorkbookInspection } from "../src/shared/contracts";
import { AttentionRequiredError, TransientLookupError, type RecallSourceAdapter } from "../src/main/services/browser";
import { JobEngine } from "../src/main/services/job-engine";
import { JournalStore, type CompletedRow, type JobJournal, type JobRecord } from "../src/main/services/journal";
import type { WorkbookService } from "../src/main/services/workbook";

const vin1 = "2FMPK4G93HBC32473";
const vin2 = "2FMPK4G95HBC32474";
const tempDirectories: string[] = [];
async function tempDir(): Promise<string> { const value = await fs.mkdtemp(path.join(os.tmpdir(), "nhtsa-engine-")); tempDirectories.push(value); return value; }
afterEach(async () => { await Promise.all(tempDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))); });

class FakeWorkbook {
  constructor(
    private readonly root: string,
    private readonly jobRecords: JobRecord[],
    private readonly onWrite: (completed: CompletedRow[]) => Promise<void> = async () => undefined,
  ) {}
  async inspect(): Promise<WorkbookInspection> { return { path: path.join(this.root, "input.xlsx"), fileName: "input.xlsx", sheets: [{ name: "Inventory", mapping: { headerRow: 1, vin: 2, recalls: 6, advanceNotice: 7 }, headerLabels: {}, dataRows: this.jobRecords.length, validVins: this.jobRecords.length, invalidVins: 0, existingRecallCells: 0, existingFordResultCells: 0, fordReady: false }] }; }
  async records(): Promise<JobRecord[]> { return this.jobRecords; }
  async createOutput(): Promise<{ outputPath: string; errorReportPath: string }> { return { outputPath: path.join(this.root, "output.xlsx"), errorReportPath: path.join(this.root, "errors.csv") }; }
  async writeVerifiedResults(_outputPath: string, _sheetName: string, completed: CompletedRow[]): Promise<void> { await this.onWrite(completed); }
  async recoverAtomic(): Promise<void> {}
}

class FakeSource implements RecallSourceAdapter {
  calls: string[] = [];
  screenshotCalls = 0;
  constructor(private readonly behavior: (vin: string, attempt: number) => Promise<RecallResult>) {}
  async launch(): Promise<void> {}
  async disconnect(): Promise<void> {}
  async lookup(vin: string): Promise<RecallResult> { this.calls.push(vin); return this.behavior(vin, this.calls.length); }
  async screenshot(): Promise<void> { this.screenshotCalls += 1; }
  async bringToFront(): Promise<void> {}
}

const request: StartJobRequest = { workbookPath: "input.xlsx", sheetName: "Inventory", outputDirectory: ".", recallSource: "nhtsa", runMode: "full", testLimit: 5, pacing: { mode: "safe", delaySeconds: 15 }, overwriteExisting: false };
const clear = (vin: string): RecallResult => ({ vin, openRecalls: [], advanceNotices: [], clear: true });
async function until(engine: JobEngine, predicate: (snapshot: JobSnapshot) => boolean): Promise<JobSnapshot> {
  for (let index = 0; index < 100; index += 1) {
    const snapshot = engine.snapshot();
    if (predicate(snapshot)) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out; last state: ${engine.snapshot().status}`);
}

describe("job engine reliability", () => {
  it("stops after the current verified VIN without starting the next row", async () => {
    const root = await tempDir();
    let releaseFirst!: () => void;
    const firstCanFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const source = new FakeSource(async (vin) => {
      if (vin === vin1) await firstCanFinish;
      return clear(vin);
    });
    const workbook = new FakeWorkbook(root, [
      { row: 2, vin: vin1, rawVin: vin1 },
      { row: 3, vin: vin2, rawVin: vin2 },
    ]);
    const engine = new JobEngine({ workbook: workbook as unknown as WorkbookService, journals: new JournalStore(root), source, diagnosticsPath: root, emit: () => undefined, alert: () => undefined, isOnline: () => true, delay: async () => undefined });
    await engine.initialize();
    await engine.start({ ...request, outputDirectory: root });
    await until(engine, () => source.calls.length === 1);
    const stopping = await engine.stopAfterCurrent();
    expect(stopping.status).toBe("stopping");
    releaseFirst();
    const stopped = await until(engine, (snapshot) => snapshot.status === "paused");
    expect(source.calls).toEqual([vin1]);
    expect(stopped.counts.processed).toBe(1);
    expect(stopped.counts.remaining).toBe(1);
  });

  it("retries timeouts with cooldowns and saves only the verified attempt", async () => {
    const root = await tempDir();
    const source = new FakeSource(async (vin, attempt) => {
      if (attempt < 3) throw new TransientLookupError("timeout");
      return clear(vin);
    });
    const workbook = new FakeWorkbook(root, [{ row: 2, vin: vin1, rawVin: vin1 }]);
    const engine = new JobEngine({ workbook: workbook as unknown as WorkbookService, journals: new JournalStore(root), source, diagnosticsPath: root, emit: () => undefined, alert: () => undefined, isOnline: () => true, delay: async () => undefined });
    await engine.initialize();
    await engine.start({ ...request, outputDirectory: root });
    const done = await until(engine, (snapshot) => snapshot.status === "completed");
    expect(source.calls).toEqual([vin1, vin1, vin1]);
    expect(done.counts.processed).toBe(1);
    expect(done.counts.errors).toBe(0);
  });

  it("pauses immediately for CAPTCHA and never marks the VIN clear", async () => {
    const root = await tempDir();
    const source = new FakeSource(async (vin, attempt) => {
      if (attempt === 1) throw new AttentionRequiredError("Complete CAPTCHA", "captcha");
      return clear(vin);
    });
    const alert = vi.fn();
    const workbook = new FakeWorkbook(root, [{ row: 2, vin: vin1, rawVin: vin1 }]);
    const engine = new JobEngine({ workbook: workbook as unknown as WorkbookService, journals: new JournalStore(root), source, diagnosticsPath: root, emit: () => undefined, alert, isOnline: () => true, delay: async () => undefined });
    await engine.initialize();
    await engine.start({ ...request, outputDirectory: root });
    const paused = await until(engine, (snapshot) => snapshot.status === "needs-attention");
    expect(paused.counts.processed).toBe(0);
    expect(paused.counts.clear).toBe(0);
    expect(paused.counts.errors).toBe(1);
    expect(source.screenshotCalls).toBe(1);
    expect(alert).toHaveBeenCalled();
    await engine.resume();
    const done = await until(engine, (snapshot) => snapshot.status === "completed");
    expect(source.calls).toEqual([vin1, vin1]);
    expect(done.counts.processed).toBe(1);
    expect(done.counts.errors).toBe(0);
  });

  it("does not mark a VIN completed when the atomic workbook save fails", async () => {
    const root = await tempDir();
    const store = new JournalStore(root);
    const source = new FakeSource(async (vin) => clear(vin));
    const workbook = new FakeWorkbook(root, [{ row: 2, vin: vin1, rawVin: vin1 }], async () => { throw new Error("Workbook save failed"); });
    const engine = new JobEngine({ workbook: workbook as unknown as WorkbookService, journals: store, source, diagnosticsPath: root, emit: () => undefined, alert: () => undefined, isOnline: () => true, delay: async () => undefined });
    await engine.initialize();
    await engine.start({ ...request, outputDirectory: root });
    const stopped = await until(engine, (snapshot) => snapshot.status === "needs-attention");
    expect(stopped.counts.processed).toBe(0);
    expect(stopped.counts.errors).toBe(1);
    expect((await store.active())?.completed).toHaveLength(0);
  });

  it("resumes an interrupted journal at the first unfinished row", async () => {
    const root = await tempDir();
    const store = new JournalStore(root);
    const now = new Date().toISOString();
    const journal: JobJournal = {
      version: 1, id: "resume-job", status: "running", createdAt: now, updatedAt: now,
      request: { ...request, outputDirectory: root }, originalPath: path.join(root, "input.xlsx"), outputPath: path.join(root, "output.xlsx"), errorReportPath: path.join(root, "errors.csv"),
      records: [{ row: 2, vin: vin1, rawVin: vin1 }, { row: 3, vin: vin2, rawVin: vin2 }],
      completed: [{ row: 2, vin: vin1, completedAt: now, result: clear(vin1) }],
      errors: [{ row: 2, vin: vin1, reason: "Old save bookkeeping error", attempts: 1, timestamp: now, transient: false }], logs: [],
    };
    await store.save(journal);
    const source = new FakeSource(async (vin) => clear(vin));
    const workbook = new FakeWorkbook(root, journal.records);
    const engine = new JobEngine({ workbook: workbook as unknown as WorkbookService, journals: store, source, diagnosticsPath: root, emit: () => undefined, alert: () => undefined, isOnline: () => true, delay: async () => undefined });
    const initial = await engine.initialize();
    expect(initial.canResumeInterrupted).toBe(true);
    await engine.resume();
    const done = await until(engine, (snapshot) => snapshot.status === "completed");
    expect(source.calls).toEqual([vin2]);
    expect(done.counts.processed).toBe(2);
    expect(done.counts.errors).toBe(0);
  });
});
