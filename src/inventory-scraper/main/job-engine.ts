import { randomUUID } from "node:crypto";
import type {
  InventoryActivityEntry, InventoryCounts, InventoryExportResult, InventoryJobSnapshot, InventoryJournalState,
  SiteProgress, StartInventoryJobRequest, SubmittedWebsite,
} from "../shared/contracts";
import { deduplicateVehicles } from "../shared/vehicle";
import type { CrawlUpdate, SiteCrawlResult } from "./crawler";
import { InventorySiteError } from "./crawler";
import { InventoryJournalStore } from "./journal";
import { diagnosticUrl } from "../shared/url-policy";

export interface InventoryCrawlerLike {
  crawl(site: SubmittedWebsite, options: StartInventoryJobRequest["options"], signal: AbortSignal, update: (value: CrawlUpdate) => void): Promise<SiteCrawlResult>;
}

interface InventoryJobEngineOptions {
  crawler: InventoryCrawlerLike;
  journal: InventoryJournalStore;
  emit(snapshot: InventoryJobSnapshot): void;
  cancelActive(): Promise<void>;
  delay?(milliseconds: number): Promise<void>;
}

const EMPTY_COUNTS: InventoryCounts = {
  websitesTotal: 0,
  websitesCompleted: 0,
  websitesWarning: 0,
  websitesFailed: 0,
  fordVehicles: 0,
  validVins: 0,
  duplicatesMerged: 0,
  excluded: 0,
};

function emptySnapshot(): InventoryJobSnapshot {
  return {
    status: "idle",
    updatedAt: new Date().toISOString(),
    sites: [],
    vehicles: [],
    excluded: [],
    counts: { ...EMPTY_COUNTS },
    logs: [],
    incomplete: false,
    canResume: false,
  };
}

function initialSite(site: SubmittedWebsite): SiteProgress {
  return {
    id: site.id,
    submittedUrl: site.originalUrl,
    normalizedUrl: site.normalizedUrl,
    dealershipName: site.hostname,
    status: "waiting",
    pagesProcessed: 0,
    listingsDiscovered: 0,
    validFordVins: 0,
    excluded: 0,
    duplicatesMerged: 0,
    retryCount: 0,
    warnings: [...site.warnings],
  };
}

function failureStatus(error: unknown): SiteProgress["status"] {
  if (error instanceof InventorySiteError) {
    if (error.kind === "blocked") return "access-blocked";
    if (error.kind === "timeout") return "timed-out";
    if (error.kind === "manual-review") return "manual-review";
    if (error.kind === "cancelled") return "cancelled";
  }
  return "failed";
}

export class InventoryJobEngine {
  private value = emptySnapshot();
  private request: StartInventoryJobRequest | null = null;
  private controller: AbortController | null = null;
  private processing: Promise<void> | null = null;
  private readonly delay: (milliseconds: number) => Promise<void>;

  constructor(private readonly options: InventoryJobEngineOptions) {
    this.delay = options.delay ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  async initialize(): Promise<void> {
    const journal = await this.options.journal.load();
    if (!journal) return;
    this.request = {
      ...journal.request,
      options: { ...journal.request.options, includeNew: false, includeUsed: true },
    };
    this.value = journal.snapshot;
    if (["running", "cancelling"].includes(this.value.status)) {
      this.value.status = "idle";
      this.value.sites = this.value.sites.map((site) => ["discovering", "processing", "validating"].includes(site.status) ? { ...site, status: "waiting" } : site);
      this.log("warning", "Interrupted inventory job found.", "Completed dealerships and reviewed vehicles were preserved in the separate inventory journal.");
    }
    this.value.canResume = this.value.sites.some((site) => ["waiting", "cancelled"].includes(site.status));
    this.touch();
  }

  snapshot(): InventoryJobSnapshot { return structuredClone(this.value); }

  async start(request: StartInventoryJobRequest): Promise<InventoryJobSnapshot> {
    if (this.processing) throw new Error("An inventory scrape is already running.");
    this.request = structuredClone(request);
    this.value = {
      ...emptySnapshot(),
      id: randomUUID(),
      status: "running",
      startedAt: new Date().toISOString(),
      sites: request.websites.map(initialSite),
      counts: { ...EMPTY_COUNTS, websitesTotal: request.websites.length },
    };
    this.log("success", `Inventory scrape started for ${request.websites.length} website${request.websites.length === 1 ? "" : "s"}.`);
    await this.persist();
    this.processing = this.run().finally(() => { this.processing = null; });
    return this.snapshot();
  }

  async resume(): Promise<InventoryJobSnapshot> {
    if (this.processing) throw new Error("The inventory scrape is already running.");
    if (!this.request || !this.value.canResume) throw new Error("No interrupted inventory scrape is available to resume.");
    this.resetUnfinishedSitesForResume();
    this.value.status = "running";
    this.value.canResume = false;
    this.value.sites = this.value.sites.map((site) => site.status === "cancelled" ? { ...site, status: "waiting", error: undefined } : site);
    this.log("info", "Inventory scrape resumed from the first unfinished dealership.");
    await this.persist();
    this.processing = this.run().finally(() => { this.processing = null; });
    return this.snapshot();
  }

  async cancel(): Promise<InventoryJobSnapshot> {
    if (!this.processing || this.value.status !== "running") return this.snapshot();
    this.value.status = "cancelling";
    this.log("warning", "Cancellation requested. Completed dealership results will be preserved.");
    this.controller?.abort();
    await this.options.cancelActive();
    this.emit();
    return this.snapshot();
  }

  async retrySite(siteId: string): Promise<InventoryJobSnapshot> {
    if (this.processing) throw new Error("Wait for the current inventory scrape to finish before retrying a website.");
    if (!this.request) throw new Error("No inventory job is available.");
    const site = this.value.sites.find((item) => item.id === siteId);
    if (!site) throw new Error("The selected website is no longer part of this job.");
    if (["complete", "complete-with-warnings", "no-ford-inventory"].includes(site.status)) throw new Error("That website completed and does not require a failed-site retry.");
    Object.assign(site, { status: "waiting", error: undefined, completedAt: undefined, warnings: [], pagesProcessed: 0, listingsDiscovered: 0, validFordVins: 0, excluded: 0, duplicatesMerged: 0 });
    this.value.status = "running";
    this.value.canResume = false;
    this.log("info", `Retrying ${site.submittedUrl}.`);
    await this.persist();
    this.processing = this.run(new Set([siteId])).finally(() => { this.processing = null; });
    return this.snapshot();
  }

  async setVehicleIncluded(vin: string, included: boolean): Promise<InventoryJobSnapshot> {
    const vehicle = this.value.vehicles.find((item) => item.vin === vin);
    if (!vehicle) throw new Error("The selected vehicle is no longer available.");
    vehicle.included = included;
    this.log("info", `${vin} was ${included ? "restored to" : "removed from"} the export.`);
    await this.persist();
    this.emit();
    return this.snapshot();
  }

  async recordExport(result: InventoryExportResult): Promise<void> {
    this.value.outputPath = result.outputPath;
    this.value.reportPath = result.reportPath;
    this.log("success", `${result.vehiclesExported} Ford vehicle${result.vehiclesExported === 1 ? "" : "s"} exported in Recall Tester format.`);
    await this.persist();
    this.emit();
  }

  async waitForIdle(): Promise<void> { await this.processing; }

  private async run(onlySiteIds?: Set<string>): Promise<void> {
    if (!this.request) return;
    this.controller = new AbortController();
    try {
      for (const submitted of this.request.websites) {
        if (onlySiteIds && !onlySiteIds.has(submitted.id)) continue;
        const site = this.value.sites.find((item) => item.id === submitted.id)!;
        if (site.status !== "waiting") continue;
        if (this.controller.signal.aborted) break;
        await this.processSite(submitted, site, this.controller.signal);
        await this.persist();
      }
      const cancelled = this.controller.signal.aborted || this.value.status === "cancelling";
      this.value.status = cancelled ? "cancelled" : "completed";
      this.value.completedAt = new Date().toISOString();
      this.value.canResume = cancelled && this.value.sites.some((site) => ["waiting", "cancelled"].includes(site.status));
      this.value.incomplete = cancelled || this.value.sites.some((site) => !["complete", "no-ford-inventory"].includes(site.status) || site.warnings.length > 0);
      this.value.currentSiteId = undefined;
      this.value.currentDealership = undefined;
      this.recount();
      this.log(cancelled ? "warning" : this.value.incomplete ? "warning" : "success", cancelled ? "Inventory scrape cancelled. Partial results are available for review." : this.value.incomplete ? "Inventory scrape finished with warnings or unresolved websites." : "Inventory scrape completed successfully.");
      await this.persist();
      this.emit();
    } finally {
      this.controller = null;
    }
  }

  private async processSite(submitted: SubmittedWebsite, site: SiteProgress, signal: AbortSignal): Promise<void> {
    const maximumAttempts = this.request?.options.retryFailedSites ? 2 : 1;
    for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
      if (signal.aborted) { site.status = "cancelled"; return; }
      site.startedAt ??= new Date().toISOString();
      site.status = "discovering";
      site.retryCount = attempt - 1;
      this.value.currentSiteId = site.id;
      this.value.currentDealership = site.dealershipName;
      this.log("info", `${attempt > 1 ? "Retrying" : "Processing"} ${diagnosticUrl(site.submittedUrl)}.`);
      this.emit();
      try {
        const result = await this.options.crawler.crawl(submitted, this.request!.options, signal, (update) => {
          Object.assign(site, {
            status: update.status,
            dealershipName: update.dealershipName ?? site.dealershipName,
            pagesProcessed: update.pagesProcessed ?? site.pagesProcessed,
            listingsDiscovered: update.listingsDiscovered ?? site.listingsDiscovered,
            validFordVins: update.validFordVins ?? site.validFordVins,
            excluded: update.excluded ?? site.excluded,
            duplicatesMerged: update.duplicatesMerged ?? site.duplicatesMerged,
            method: update.method ?? site.method,
          });
          if (update.warning && !site.warnings.includes(update.warning)) site.warnings.push(update.warning);
          this.value.currentDealership = site.dealershipName;
          this.touch();
          this.recount();
          this.options.emit(this.snapshot());
        });
        this.applyResult(site, result);
        this.log(result.warnings.length ? "warning" : "success", `${site.dealershipName}: ${result.vehicles.length} unique valid Ford VIN${result.vehicles.length === 1 ? "" : "s"} found.`);
        return;
      } catch (error) {
        const status = failureStatus(error);
        if (status === "cancelled" || signal.aborted) { site.status = "cancelled"; site.error = "Cancelled by the user."; return; }
        const message = error instanceof Error ? error.message : String(error);
        if (attempt < maximumAttempts && !["access-blocked", "manual-review"].includes(status)) {
          site.status = "waiting";
          site.error = message;
          this.log("warning", `${site.dealershipName} will be retried once after a short cooldown.`, message);
          this.emit();
          await this.delay(3_000);
          continue;
        }
        site.status = status;
        site.error = message;
        site.completedAt = new Date().toISOString();
        this.log("error", `${site.dealershipName} requires review.`, message);
        return;
      }
    }
  }

  private applyResult(site: SiteProgress, result: SiteCrawlResult): void {
    const global = deduplicateVehicles([...this.value.vehicles, ...result.vehicles]);
    this.value.vehicles = global.vehicles;
    this.value.excluded.push(...result.excluded);
    Object.assign(site, {
      dealershipName: result.dealershipName,
      status: result.vehicles.length ? result.warnings.length ? "complete-with-warnings" : "complete" : "no-ford-inventory",
      pagesProcessed: result.pagesProcessed,
      reportedInventoryCount: result.reportedInventoryCount,
      listingsDiscovered: result.listingsDiscovered,
      validFordVins: result.vehicles.length,
      excluded: result.excluded.length,
      duplicatesMerged: result.duplicatesMerged,
      warnings: [...new Set([...site.warnings, ...result.warnings])],
      method: result.method,
      error: undefined,
      completedAt: new Date().toISOString(),
    });
    this.recount();
  }

  private resetUnfinishedSitesForResume(): void {
    if (!this.request) return;
    const unfinishedIds = new Set(this.value.sites.filter((site) => ["waiting", "cancelled"].includes(site.status)).map((site) => site.id));
    const unfinishedUrls = new Set(this.request.websites.filter((site) => unfinishedIds.has(site.id)).map((site) => site.originalUrl));
    this.value.vehicles = this.value.vehicles.filter((vehicle) => !unfinishedUrls.has(vehicle.submittedUrl));
    this.value.excluded = this.value.excluded.filter((vehicle) => !unfinishedUrls.has(vehicle.submittedUrl));
    this.value.sites = this.value.sites.map((site) => {
      if (!unfinishedIds.has(site.id)) return site;
      const submitted = this.request!.websites.find((item) => item.id === site.id);
      return {
        ...site,
        status: "waiting",
        pagesProcessed: 0,
        reportedInventoryCount: undefined,
        listingsDiscovered: 0,
        validFordVins: 0,
        excluded: 0,
        duplicatesMerged: 0,
        retryCount: 0,
        warnings: [...(submitted?.warnings ?? [])],
        error: undefined,
        startedAt: undefined,
        completedAt: undefined,
      };
    });
    this.recount();
  }

  private recount(): void {
    const completed = this.value.sites.filter((site) => ["complete", "complete-with-warnings", "no-ford-inventory"].includes(site.status));
    const warnings = this.value.sites.filter((site) => site.status === "complete-with-warnings" || site.warnings.length > 0);
    const failed = this.value.sites.filter((site) => ["access-blocked", "timed-out", "failed", "manual-review"].includes(site.status));
    this.value.counts = {
      websitesTotal: this.value.sites.length,
      websitesCompleted: completed.length,
      websitesWarning: warnings.length,
      websitesFailed: failed.length,
      fordVehicles: this.value.vehicles.length,
      validVins: this.value.vehicles.length,
      duplicatesMerged: this.value.sites.reduce((sum, site) => sum + site.duplicatesMerged, 0),
      excluded: this.value.excluded.length,
    };
  }

  private log(level: InventoryActivityEntry["level"], message: string, details?: string): void {
    this.value.logs.push({ id: randomUUID(), timestamp: new Date().toISOString(), level, message, details });
    if (this.value.logs.length > 1_000) this.value.logs.splice(0, this.value.logs.length - 1_000);
    this.touch();
  }

  private touch(): void { this.value.updatedAt = new Date().toISOString(); }
  private emit(): void { this.touch(); this.recount(); this.options.emit(this.snapshot()); }

  private async persist(): Promise<void> {
    if (!this.request) return;
    this.touch();
    const state: InventoryJournalState = { version: 1, request: this.request, snapshot: this.value };
    await this.options.journal.save(state);
  }
}
