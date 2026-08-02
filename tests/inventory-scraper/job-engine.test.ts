import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SiteCrawlResult } from "../../src/inventory-scraper/main/crawler";
import { InventorySiteError } from "../../src/inventory-scraper/main/crawler";
import { InventoryJobEngine, type InventoryCrawlerLike } from "../../src/inventory-scraper/main/job-engine";
import { InventoryJournalStore } from "../../src/inventory-scraper/main/journal";
import type { InventoryVehicle, StartInventoryJobRequest, SubmittedWebsite } from "../../src/inventory-scraper/shared/contracts";
import { validateWebsiteInputs } from "../../src/inventory-scraper/shared/url-policy";
import { validateVehicleCandidate } from "../../src/inventory-scraper/shared/vehicle";

const directories: string[] = [];
async function temporaryDirectory(): Promise<string> { const value = await fs.mkdtemp(path.join(os.tmpdir(), "inventory-job-")); directories.push(value); return value; }
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))); });

function vehicle(site: SubmittedWebsite, vin: string): InventoryVehicle {
  return validateVehicleCandidate({ vin, year: 2017, make: "Ford", model: "Edge", dealershipName: site.hostname, submittedUrl: site.originalUrl, sourceUrl: `${site.normalizedUrl}vehicle`, method: "json-ld" }).vehicle!;
}

function result(site: SubmittedWebsite, vin: string): SiteCrawlResult {
  return { dealershipName: site.hostname, vehicles: [vehicle(site, vin)], excluded: [], pagesProcessed: 2, listingsDiscovered: 1, duplicatesMerged: 0, warnings: [], method: "json-ld" };
}

const options: StartInventoryJobRequest["options"] = { includeNew: false, includeUsed: true, maximumMinutesPerSite: 10, retryFailedSites: false };

describe("isolated inventory job engine", () => {
  it("continues to the next dealership when one site fails", async () => {
    const root = await temporaryDirectory();
    const sites = validateWebsiteInputs(["first.example", "blocked.example", "third.example"]).accepted;
    const crawler: InventoryCrawlerLike = {
      async crawl(site) {
        if (site.hostname === "blocked.example") throw new InventorySiteError("Access denied", "blocked");
        return result(site, site.hostname === "first.example" ? "2FMPK4G93HBC32473" : "2FMPK4G95HBC32474");
      },
    };
    const engine = new InventoryJobEngine({ crawler, journal: new InventoryJournalStore(root), emit: () => undefined, cancelActive: async () => undefined, delay: async () => undefined });
    await engine.start({ websites: sites, options });
    await engine.waitForIdle();
    const snapshot = engine.snapshot();
    expect(snapshot.status).toBe("completed");
    expect(snapshot.vehicles).toHaveLength(2);
    expect(snapshot.sites.map((site) => site.status)).toEqual(["complete", "access-blocked", "complete"]);
    expect(snapshot.incomplete).toBe(true);
  });

  it("cancels active work, preserves completed results, and remains resumable", async () => {
    const root = await temporaryDirectory();
    const sites = validateWebsiteInputs(["first.example", "slow.example"]).accepted;
    let calls = 0;
    const crawler: InventoryCrawlerLike = {
      async crawl(site, _settings, signal) {
        calls += 1;
        if (calls === 1) return result(site, "2FMPK4G93HBC32473");
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5_000);
          signal.addEventListener("abort", () => { clearTimeout(timer); reject(new InventorySiteError("cancelled", "cancelled")); }, { once: true });
        });
        return result(site, "2FMPK4G95HBC32474");
      },
    };
    const engine = new InventoryJobEngine({ crawler, journal: new InventoryJournalStore(root), emit: () => undefined, cancelActive: async () => undefined, delay: async () => undefined });
    await engine.start({ websites: sites, options });
    while (calls < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    await engine.cancel();
    await engine.waitForIdle();
    const snapshot = engine.snapshot();
    expect(snapshot.status).toBe("cancelled");
    expect(snapshot.vehicles.map((item) => item.vin)).toEqual(["2FMPK4G93HBC32473"]);
    expect(snapshot.canResume).toBe(true);
  });

  it("restores an interrupted journal without mixing it with recall state", async () => {
    const root = await temporaryDirectory();
    const sites = validateWebsiteInputs(["first.example", "second.example"]).accepted;
    const journal = new InventoryJournalStore(root);
    await journal.save({
      version: 1,
      request: { websites: sites, options: { ...options, includeNew: true, includeUsed: false } },
      snapshot: {
        id: "saved", status: "running", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        sites: [
          { id: sites[0].id, submittedUrl: sites[0].originalUrl, normalizedUrl: sites[0].normalizedUrl, dealershipName: sites[0].hostname, status: "complete", pagesProcessed: 1, listingsDiscovered: 1, validFordVins: 1, excluded: 0, duplicatesMerged: 0, retryCount: 0, warnings: [] },
          { id: sites[1].id, submittedUrl: sites[1].originalUrl, normalizedUrl: sites[1].normalizedUrl, dealershipName: sites[1].hostname, status: "processing", pagesProcessed: 0, listingsDiscovered: 0, validFordVins: 0, excluded: 0, duplicatesMerged: 0, retryCount: 0, warnings: [] },
        ],
        vehicles: [vehicle(sites[0], "2FMPK4G93HBC32473"), vehicle(sites[1], "1FADP3E22EL399966")],
        excluded: [{ vinCandidate: "BADVIN", year: "", make: "", model: "", dealershipName: sites[1].hostname, submittedUrl: sites[1].originalUrl, sourceUrl: sites[1].normalizedUrl, reason: "Stale partial result", collectedAt: new Date().toISOString() }],
        counts: { websitesTotal: 2, websitesCompleted: 1, websitesWarning: 0, websitesFailed: 0, fordVehicles: 2, validVins: 2, duplicatesMerged: 0, excluded: 1 }, logs: [], incomplete: true, canResume: false,
      },
    });
    let resumedOptions: StartInventoryJobRequest["options"] | undefined;
    const crawler: InventoryCrawlerLike = { async crawl(site, receivedOptions) { resumedOptions = receivedOptions; return result(site, "2FMPK4G95HBC32474"); } };
    const engine = new InventoryJobEngine({ crawler, journal, emit: () => undefined, cancelActive: async () => undefined, delay: async () => undefined });
    await engine.initialize();
    expect(engine.snapshot().canResume).toBe(true);
    await engine.resume();
    await engine.waitForIdle();
    expect(resumedOptions).toMatchObject({ includeNew: false, includeUsed: true });
    expect(engine.snapshot().vehicles).toHaveLength(2);
    expect(engine.snapshot().excluded).toHaveLength(0);
    expect(engine.snapshot().sites.every((site) => site.status === "complete")).toBe(true);
  });

  it("does not retry a completed warning site and preserves merged batch data", async () => {
    const root = await temporaryDirectory();
    const sites = validateWebsiteInputs(["first.example"]).accepted;
    const crawler: InventoryCrawlerLike = {
      async crawl(site) { return { ...result(site, "2FMPK4G93HBC32473"), warnings: ["Visible count could not be reconciled."] }; },
    };
    const engine = new InventoryJobEngine({ crawler, journal: new InventoryJournalStore(root), emit: () => undefined, cancelActive: async () => undefined, delay: async () => undefined });
    await engine.start({ websites: sites, options });
    await engine.waitForIdle();
    expect(engine.snapshot().sites[0].status).toBe("complete-with-warnings");
    await expect(engine.retrySite(sites[0].id)).rejects.toThrow(/completed/);
    expect(engine.snapshot().vehicles).toHaveLength(1);
  });

  it("recovers the scraper journal from a durable temporary copy", async () => {
    const root = await temporaryDirectory();
    const sites = validateWebsiteInputs(["first.example"]).accepted;
    const state = {
      version: 1 as const,
      request: { websites: sites, options },
      snapshot: {
        id: "recovery", status: "cancelled" as const, updatedAt: new Date().toISOString(),
        sites: [{ id: sites[0].id, submittedUrl: sites[0].originalUrl, normalizedUrl: sites[0].normalizedUrl, dealershipName: sites[0].hostname, status: "waiting" as const, pagesProcessed: 0, listingsDiscovered: 0, validFordVins: 0, excluded: 0, duplicatesMerged: 0, retryCount: 0, warnings: [] }],
        vehicles: [], excluded: [], counts: { websitesTotal: 1, websitesCompleted: 0, websitesWarning: 0, websitesFailed: 0, fordVehicles: 0, validVins: 0, duplicatesMerged: 0, excluded: 0 }, logs: [], incomplete: true, canResume: true,
      },
    };
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, "active-job.json"), "{broken", "utf8");
    await fs.writeFile(path.join(root, "active-job.json.tmp"), JSON.stringify(state), "utf8");
    await expect(new InventoryJournalStore(root).load()).resolves.toMatchObject({ version: 1, snapshot: { id: "recovery" } });
  });
});
