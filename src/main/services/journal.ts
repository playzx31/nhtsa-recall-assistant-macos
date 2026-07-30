import { promises as fs } from "node:fs";
import path from "node:path";
import type { ActivityEntry, RecallResult, RowError, StartJobRequest } from "../../shared/contracts";

export interface JobRecord {
  readonly row: number;
  readonly vin: string;
  readonly rawVin: string;
}

export interface CompletedRow {
  row: number;
  vin: string;
  result: RecallResult;
  completedAt: string;
}

export interface JobJournal {
  version: 1;
  id: string;
  status: "running" | "paused" | "stopping" | "completed" | "needs-attention";
  createdAt: string;
  updatedAt: string;
  request: StartJobRequest;
  originalPath: string;
  outputPath: string;
  errorReportPath: string;
  records: JobRecord[];
  completed: CompletedRow[];
  errors: RowError[];
  logs: ActivityEntry[];
  attentionRow?: number;
}

export class JournalStore {
  private readonly jobsDirectory: string;

  constructor(userDataPath: string) {
    this.jobsDirectory = path.join(userDataPath, "jobs");
  }

  filePath(id: string): string { return path.join(this.jobsDirectory, `${id}.json`); }

  async save(journal: JobJournal): Promise<void> {
    await fs.mkdir(this.jobsDirectory, { recursive: true });
    journal.updatedAt = new Date().toISOString();
    const destination = this.filePath(journal.id);
    const temp = `${destination}.tmp`;
    await fs.writeFile(temp, JSON.stringify(journal, null, 2), "utf8");
    await fs.rename(temp, destination).catch(async () => {
      await fs.rm(destination, { force: true });
      await fs.rename(temp, destination);
    });
  }

  async active(): Promise<JobJournal | null> {
    try {
      await fs.mkdir(this.jobsDirectory, { recursive: true });
      const files = (await fs.readdir(this.jobsDirectory)).filter((name) => name.endsWith(".json"));
      const journals = await Promise.all(files.map(async (name) => {
        try { return JSON.parse(await fs.readFile(path.join(this.jobsDirectory, name), "utf8")) as JobJournal; }
        catch { return null; }
      }));
      return journals
        .filter((item): item is JobJournal => Boolean(item && item.status !== "completed"))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
    } catch {
      return null;
    }
  }
}
