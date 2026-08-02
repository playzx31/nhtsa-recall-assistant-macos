import path from "node:path";
import type { InventorySettings } from "../shared/contracts";
import { readRecoverableJson, writeRecoverableJson } from "./atomic-json";

export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  includeNew: false,
  includeUsed: true,
  maximumMinutesPerSite: 10,
  retryFailedSites: true,
  outputDirectory: "",
  outputFileName: "used-ford-inventory.xlsx",
};

export class InventorySettingsStore {
  constructor(private readonly directory: string) {}

  private get filePath(): string { return path.join(this.directory, "settings.json"); }

  async load(): Promise<InventorySettings> {
    const parsed = await readRecoverableJson<Partial<InventorySettings>>(this.filePath);
    return { ...DEFAULT_INVENTORY_SETTINGS, ...(parsed ?? {}), includeNew: false, includeUsed: true };
  }

  async save(settings: InventorySettings): Promise<InventorySettings> {
    const usedFordOnly = { ...settings, includeNew: false, includeUsed: true };
    await writeRecoverableJson(this.filePath, usedFordOnly);
    return usedFordOnly;
  }
}
