import { promises as fs } from "node:fs";
import path from "node:path";
import type { ReynoldsSettings } from "../shared/contracts";
import { reynoldsSettingsSchema } from "../shared/schemas";

export const DEFAULT_REYNOLDS_SETTINGS: ReynoldsSettings = {
  outputDirectory: "",
  sheetName: "",
  overwriteExisting: false,
  pollIntervalMs: 650,
  resultTimeoutMs: 30_000,
  stableConfirmations: 3,
  maximumVinEntryRetries: 2,
  minimumOcrConfidence: 80,
  multipleResultsPolicy: "first-confident",
};

export class ReynoldsSettingsStore {
  private readonly file: string;
  constructor(root: string) { this.file = path.join(root, "settings.json"); }
  async load(): Promise<ReynoldsSettings> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as Record<string, unknown>;
      // v1.3.0 stored a manual calibration. Preserve ordinary user settings while
      // deliberately discarding those points so automatic discovery starts cleanly.
      delete raw.calibration;
      return reynoldsSettingsSchema.parse(raw);
    }
    catch { return { ...DEFAULT_REYNOLDS_SETTINGS }; }
  }
  async save(settings: ReynoldsSettings): Promise<ReynoldsSettings> {
    const value = reynoldsSettingsSchema.parse(settings);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(temp, this.file).catch(async () => { await fs.rm(this.file, { force: true }); await fs.rename(temp, this.file); });
    return value;
  }
}
