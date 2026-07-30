import { promises as fs } from "node:fs";
import path from "node:path";
import type { AppSettings } from "../../shared/contracts";

export const DEFAULT_SETTINGS: AppSettings = {
  outputDirectory: "",
  sheetName: "",
  recallSource: "nhtsa",
  testLimit: 1,
  pacing: { mode: "safe", delaySeconds: 15 },
};

export class SettingsStore {
  constructor(private readonly userDataPath: string) {}

  private get filePath(): string { return path.join(this.userDataPath, "settings.json"); }

  async load(): Promise<AppSettings> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, "utf8")) as Partial<AppSettings>;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        pacing: { ...DEFAULT_SETTINGS.pacing, ...(parsed.pacing ?? {}) },
      };
    } catch {
      return { ...DEFAULT_SETTINGS, pacing: { ...DEFAULT_SETTINGS.pacing } };
    }
  }

  async save(settings: AppSettings): Promise<void> {
    await fs.mkdir(this.userDataPath, { recursive: true });
    const temp = `${this.filePath}.tmp`;
    await fs.writeFile(temp, JSON.stringify(settings, null, 2), "utf8");
    await fs.rename(temp, this.filePath).catch(async () => {
      await fs.rm(this.filePath, { force: true });
      await fs.rename(temp, this.filePath);
    });
  }
}
