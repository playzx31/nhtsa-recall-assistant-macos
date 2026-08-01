import type { Page, Response } from "playwright-core";
import type { ExcludedVehicle, InventoryScrapeOptions, InventoryVehicle, SiteProgress, SubmittedWebsite } from "../shared/contracts";
import { assertPublicWebsiteUrl, sameDealershipHost } from "../shared/url-policy";
import { deduplicateVehicles, validateVehicleCandidate } from "../shared/vehicle";
import { InventoryAdapterRegistry } from "./adapters/registry";
import type { PageSnapshot } from "./adapters/types";
import { InventoryBrowserSession } from "./browser";
import { dealershipNameFromSnapshot, discoverDetailLinks, discoverInventoryLinks, discoverPaginationLinks, hasLoadMoreControl, pageFailureKind, reportedInventoryCount } from "./discovery";
import { collectInventoryPageSnapshot } from "./page-snapshot";
import { DynamicExpansionGuard, PaginationGuard } from "./pagination";

export class InventorySiteError extends Error {
  constructor(message: string, readonly kind: "blocked" | "timeout" | "manual-review" | "cancelled" | "failed") { super(message); }
}

export interface CrawlUpdate {
  status: SiteProgress["status"];
  dealershipName?: string;
  pagesProcessed?: number;
  listingsDiscovered?: number;
  validFordVins?: number;
  excluded?: number;
  duplicatesMerged?: number;
  method?: SiteProgress["method"];
  warning?: string;
}

export interface SiteCrawlResult {
  dealershipName: string;
  vehicles: InventoryVehicle[];
  excluded: ExcludedVehicle[];
  pagesProcessed: number;
  listingsDiscovered: number;
  duplicatesMerged: number;
  reportedInventoryCount?: number;
  warnings: string[];
  method?: SiteProgress["method"];
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new InventorySiteError("The website was cancelled.", "cancelled");
}

function allowedByInventoryOptions(url: string, options: InventoryScrapeOptions): boolean {
  const lower = url.toLowerCase();
  if (!options.includeUsed && /(?:used|pre[-_]?owned|certified)/.test(lower)) return false;
  if (!options.includeNew && /(?:new[-_]?inventory|new[-_]?vehicles|condition=new)/.test(lower)) return false;
  return true;
}

function guessedInventoryUrls(rootUrl: string, options: InventoryScrapeOptions): string[] {
  const origin = new URL(rootUrl).origin;
  const values = [`${origin}/inventory/`];
  if (options.includeNew) values.push(`${origin}/new-inventory/`, `${origin}/new-vehicles/`);
  if (options.includeUsed) values.push(`${origin}/used-inventory/`, `${origin}/used-vehicles/`);
  return values;
}

function sitemapUrls(text: string, rootUrl: string): string[] {
  const matches = [...text.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map((match) => match[1].replace(/&amp;/g, "&").trim());
  return [...new Set(matches.filter((value) => sameDealershipHost(value, rootUrl) && /(?:inventory|vehicle|new|used|pre[-_]?owned)/i.test(value)))].slice(0, 5_000);
}

function assertSafeLoadedPage(page: Page, rootUrl: string, response: Response | null): void {
  if (!sameDealershipHost(page.url(), rootUrl)) {
    throw new InventorySiteError("The dealership redirected outside its submitted website domain. The site requires manual review.", "manual-review");
  }
  const contentLength = Number(response?.headers()["content-length"] ?? 0);
  if (contentLength > 25_000_000) {
    throw new InventorySiteError("The dealership returned an unexpectedly large page and was stopped for safety.", "manual-review");
  }
}

async function expandDynamicInventory(page: Page, signal: AbortSignal): Promise<void> {
  const guard = new DynamicExpansionGuard(30, 3);
  while (guard.canContinue()) {
    throwIfCancelled(signal);
    const loadMore = page.getByRole("button", { name: /^(?:load|show|view) more(?: vehicles?| results?)?$/i }).first();
    const canClick = await loadMore.isVisible().catch(() => false) && await loadMore.isEnabled().catch(() => false);
    if (canClick) await loadMore.click({ timeout: 5_000 }).catch(() => undefined);
    else await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => undefined);
    await page.waitForTimeout(750);
    const height = await page.evaluate(() => document.body.scrollHeight).catch(() => 0);
    if (!guard.recordHeight(height)) break;
  }
}

export class DealershipCrawler {
  constructor(
    private readonly browser: InventoryBrowserSession,
    private readonly registry = new InventoryAdapterRegistry(),
  ) {}

  async crawl(site: SubmittedWebsite, options: InventoryScrapeOptions, signal: AbortSignal, update: (value: CrawlUpdate) => void): Promise<SiteCrawlResult> {
    await assertPublicWebsiteUrl(site.normalizedUrl);
    throwIfCancelled(signal);
    const opened = await this.browser.openSite();
    const deadline = Date.now() + options.maximumMinutesPerSite * 60_000;
    const guard = new PaginationGuard(250, 3);
    const queue: string[] = [site.normalizedUrl];
    const detailUrls = new Set<string>();
    const vehicles: InventoryVehicle[] = [];
    const excluded: ExcludedVehicle[] = [];
    const warnings: string[] = [];
    let dealershipName = site.hostname;
    let reportedCount: number | undefined;
    let listingsDiscovered = 0;
    let extractionMethod: SiteProgress["method"];
    let discoveredInventory = false;
    try {
      update({ status: "discovering" });
      const sitemapUrl = new URL("/sitemap.xml", site.normalizedUrl).toString();
      const sitemap = await this.browser.fetchPublicText(opened.context, sitemapUrl).catch(() => "");
      queue.push(...sitemapUrls(sitemap, site.normalizedUrl).filter((url) => allowedByInventoryOptions(url, options)));
      while (queue.length) {
        throwIfCancelled(signal);
        if (Date.now() > deadline) throw new InventorySiteError("The dealership exceeded its configured processing time.", "timeout");
        const url = queue.shift()!;
        if (!guard.canVisit(url) || !sameDealershipHost(url, site.normalizedUrl) || !allowedByInventoryOptions(url, options)) continue;
        guard.markVisited(url);
        const response = await opened.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch((error) => {
          throw new InventorySiteError(`The dealership page could not be loaded: ${error instanceof Error ? error.message : String(error)}`, "failed");
        });
        if (response?.status() === 403 || response?.status() === 429) throw new InventorySiteError(`The dealership returned HTTP ${response.status()} and blocked or rate-limited access.`, "blocked");
        if (response && response.status() >= 500) throw new InventorySiteError(`The dealership returned a temporary server error (HTTP ${response.status()}).`, "failed");
        assertSafeLoadedPage(opened.page, site.normalizedUrl, response);
        await opened.page.waitForTimeout(600);
        const initialSnapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson());
        if (hasLoadMoreControl(initialSnapshot) || /inventory|vehicles|cars/i.test(`${url} ${initialSnapshot.title}`)) await expandDynamicInventory(opened.page, signal);
        const snapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson()) as PageSnapshot;
        const failure = pageFailureKind(snapshot);
        if (failure === "blocked") throw new InventorySiteError("The dealership displayed an access-blocked or human-verification page.", "blocked");
        if (failure === "temporary") throw new InventorySiteError("The dealership displayed a temporary troubleshooting page.", "failed");
        dealershipName = dealershipName === site.hostname ? dealershipNameFromSnapshot(snapshot) : dealershipName;
        reportedCount = Math.max(reportedCount ?? 0, reportedInventoryCount(snapshot) ?? 0) || reportedCount;
        update({ status: "processing", dealershipName, pagesProcessed: guard.pagesVisited });
        const context = { submittedUrl: site.originalUrl, sourceUrl: snapshot.url, dealershipName, collectedAt: new Date().toISOString() };
        const extractions = this.registry.extract(snapshot, context);
        for (const extraction of extractions) {
          extractionMethod ??= extraction.method;
          listingsDiscovered += extraction.candidates.length;
          for (const candidate of extraction.candidates) {
            const validated = validateVehicleCandidate(candidate);
            if (validated.vehicle) vehicles.push(validated.vehicle); else excluded.push(validated.excluded);
          }
        }
        const inventoryLinks = discoverInventoryLinks(snapshot, site.normalizedUrl).filter((link) => allowedByInventoryOptions(link, options));
        const pagination = discoverPaginationLinks(snapshot, site.normalizedUrl).filter((link) => allowedByInventoryOptions(link, options));
        if (inventoryLinks.length) discoveredInventory = true;
        queue.push(...inventoryLinks, ...pagination);
        for (const detail of discoverDetailLinks(snapshot, site.normalizedUrl).filter((link) => allowedByInventoryOptions(link, options))) detailUrls.add(detail);
        if (guard.pagesVisited === 1 && !inventoryLinks.length && !/inventory|vehicles|cars/i.test(url)) queue.push(...guessedInventoryUrls(site.normalizedUrl, options));
        update({ status: "processing", dealershipName, pagesProcessed: guard.pagesVisited, listingsDiscovered, validFordVins: vehicles.length, excluded: excluded.length, method: extractionMethod });
      }
      for (const detailUrl of [...detailUrls].slice(0, 2_000)) {
        throwIfCancelled(signal);
        if (Date.now() > deadline || !guard.canVisit(detailUrl)) break;
        guard.markVisited(detailUrl);
        const response = await opened.page.goto(detailUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
        if (!response?.ok()) continue;
        assertSafeLoadedPage(opened.page, site.normalizedUrl, response);
        await opened.page.waitForTimeout(250);
        const snapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson()) as PageSnapshot;
        const context = { submittedUrl: site.originalUrl, sourceUrl: snapshot.url, dealershipName, collectedAt: new Date().toISOString() };
        const extractions = this.registry.extract(snapshot, context);
        for (const extraction of extractions) {
          for (const candidate of extraction.candidates) {
            candidate.method = "detail-page";
            const validated = validateVehicleCandidate(candidate);
            if (validated.vehicle) vehicles.push(validated.vehicle); else excluded.push(validated.excluded);
          }
        }
        update({ status: "processing", pagesProcessed: guard.pagesVisited, listingsDiscovered, validFordVins: vehicles.length, excluded: excluded.length });
      }
      update({ status: "validating", dealershipName });
      const deduplicated = deduplicateVehicles(vehicles);
      const recognized = deduplicated.vehicles.length + excluded.length;
      if (reportedCount !== undefined && reportedCount > recognized) warnings.push(`The website reported ${reportedCount} results, but only ${recognized} listings were recognized. The scrape may be incomplete.`);
      if (!deduplicated.vehicles.length && reportedCount !== 0) {
        const reason = discoveredInventory || listingsDiscovered ? "Inventory was found, but no complete valid Ford VIN records were available." : "The website did not expose a recognizable complete inventory or a confirmed zero-result state.";
        throw new InventorySiteError(reason, "manual-review");
      }
      return {
        dealershipName,
        vehicles: deduplicated.vehicles,
        excluded,
        pagesProcessed: guard.pagesVisited,
        listingsDiscovered,
        duplicatesMerged: deduplicated.duplicatesMerged,
        reportedInventoryCount: reportedCount,
        warnings,
        method: extractionMethod,
      };
    } finally {
      await this.browser.closeSite(opened.context);
    }
  }
}
