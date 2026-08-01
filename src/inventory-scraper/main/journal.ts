import { promises as fs } from "node:fs";
import path from "node:path";
import type { InventoryJournalState } from "../shared/contracts";
import { readRecoverableJson, writeRecoverableJson } from "./atomic-json";

export class InventoryJournalStore {
  constructor(private readonly directory: string) {}

  private get filePath(): string { return path.join(this.directory, "active-job.json"); }

  async load(): Promise<InventoryJournalState | null> {
    const value = await readRecoverableJson<InventoryJournalState>(this.filePath);
    return value?.version === 1 ? value : null;
  }

  async save(value: InventoryJournalState): Promise<void> {
    await writeRecoverableJson(this.filePath, value);
  }

  async clear(): Promise<void> {
    await Promise.all([this.filePath, `${this.filePath}.tmp`, `${this.filePath}.bak`].map((filePath) => fs.rm(filePath, { force: true })));
  }
}
