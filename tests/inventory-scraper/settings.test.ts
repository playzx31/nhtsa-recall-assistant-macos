import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InventorySettingsStore } from "../../src/inventory-scraper/main/settings";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe("used-Ford-only inventory settings", () => {
  it("migrates older new-and-used settings to the protected used-only scope", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "inventory-settings-"));
    directories.push(root);
    await fs.writeFile(path.join(root, "settings.json"), JSON.stringify({ includeNew: true, includeUsed: false, maximumMinutesPerSite: 5 }), "utf8");
    const loaded = await new InventorySettingsStore(root).load();
    expect(loaded).toMatchObject({ includeNew: false, includeUsed: true, maximumMinutesPerSite: 5 });
  });
});
