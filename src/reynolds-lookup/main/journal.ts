import { promises as fs } from "node:fs";
import path from "node:path";
import type { ReynoldsActivityEntry, ReynoldsCompletedRow, ReynoldsCounts, ReynoldsRowError, ReynoldsWorkflowState, StartReynoldsJobRequest } from "../shared/contracts";
import type { ReynoldsJobRecord } from "./workbook";

export interface ReynoldsLockedTransaction {
  transactionId: string;
  row: number;
  vin: string;
  worksheetName: string;
  outputPath: string;
  searchTriggerCount: number;
  previousResultFingerprint?: string;
  workflowState: ReynoldsWorkflowState;
  startedAt: string;
}

export interface ReynoldsJournal {
  version: 1;
  id: string;
  status: "running" | "paused" | "stopping" | "stopped" | "needs-attention" | "completed";
  createdAt: string;
  updatedAt: string;
  request: StartReynoldsJobRequest;
  sourceWorkbookPath: string;
  outputPath: string;
  auditReportPath: string;
  records: ReynoldsJobRecord[];
  completed: ReynoldsCompletedRow[];
  errors: ReynoldsRowError[];
  logs: ReynoldsActivityEntry[];
  counts: ReynoldsCounts;
  screenProfileId?: string;
  calibrationProfileId?: string;
  lockedTransaction?: ReynoldsLockedTransaction;
}

export class ReynoldsJournalStore {
  private readonly jobsDirectory: string;
  constructor(root: string) { this.jobsDirectory = path.join(root, "jobs"); }
  filePath(id: string): string { return path.join(this.jobsDirectory, `${id}.json`); }
  async save(journal: ReynoldsJournal): Promise<void> {
    await fs.mkdir(this.jobsDirectory, { recursive: true });
    journal.updatedAt = new Date().toISOString();
    const destination = this.filePath(journal.id);
    const temp = `${destination}.tmp`;
    await fs.writeFile(temp, JSON.stringify(journal, null, 2), "utf8");
    await fs.rename(temp, destination).catch(async () => { await fs.rm(destination, { force: true }); await fs.rename(temp, destination); });
  }
  async active(): Promise<ReynoldsJournal | null> {
    try {
      await fs.mkdir(this.jobsDirectory, { recursive: true });
      const files = (await fs.readdir(this.jobsDirectory)).filter((file) => file.endsWith(".json"));
      const values = await Promise.all(files.map(async (file) => {
        try { return JSON.parse(await fs.readFile(path.join(this.jobsDirectory, file), "utf8")) as ReynoldsJournal; }
        catch { return null; }
      }));
      return values.filter((value): value is ReynoldsJournal => Boolean(value && value.status !== "completed" && value.status !== "stopped")).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
    } catch { return null; }
  }
}
