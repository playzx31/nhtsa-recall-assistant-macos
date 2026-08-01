import path from "node:path";
import type { InventorySettings } from "../shared/contracts";
import { readRecoverableJson, writeRecoverableJson } from "./atomic-json";

export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = {
  includeNew: true,
  includeUsed: true,
  maximumMinutesPerSite: 10,
  retryFailedSites: true,
  outputDirectory: "",
  outputFileName: "ford-dealer-inventory.xlsx",
};

export class InventorySettingsStore {
  constructor(private readonly directory: string) {}

  private get filePath(): string { return path.join(this.directory, "settings.json"); }

  async load(): Promise<InventorySettings> {
    const parsed = await readRecoverableJson<Partial<InventorySettings>>(this.filePath);
    return { ...DEFAULT_INVENTORY_SETTINGS, ...(parsed ?? {}) };
  }

  async save(settings: InventorySettings): Promise<InventorySettings> {
    await writeRecoverableJson(this.filePath, settings);
    return settings;
  }
}
