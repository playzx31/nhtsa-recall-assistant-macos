import type { Page, Response } from "playwright-core";
import type { ExcludedVehicle, InventoryMethod, InventoryScrapeOptions, InventoryVehicle, SiteProgress, SubmittedWebsite, VehicleCandidate } from "../shared/contracts";
import { assertPublicWebsiteUrl, sameDealershipHost } from "../shared/url-policy";
import { cleanText, deduplicateVehicles, normalizedFordMake, validateVehicleCandidate } from "../shared/vehicle";
import { InventoryAdapterRegistry } from "./adapters/registry";
import type { PageSnapshot } from "./adapters/types";
import { InventoryBrowserSession } from "./browser";
import {
  dealershipNameFromSnapshot,
  discoverDetailLinks,
  discoverInventoryLinks,
  discoverPaginationLinks,
  hasLoadMoreControl,
  isUsedFordInventoryPage,
  isUsedFordScopeUrl,
  isVehicleDetailUrl,
  pageFailureKind,
  reportedInventoryCount,
} from "./discovery";
import { dismissNonEssentialOverlays } from "./overlays";
import { collectInventoryPageSnapshot } from "./page-snapshot";
import { DynamicExpansionGuard, PaginationGuard } from "./pagination";

const METHOD_STRENGTH: Record<InventoryMethod, number> = {
  "generic-card": 1,
  "structured-data": 2,
  "json-ld": 3,
  "public-json": 4,
  "detail-page": 5,
};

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

export function guessedUsedFordInventoryUrls(rootUrl: string): string[] {
  const origin = new URL(rootUrl).origin;
  return [
    `${origin}/searchused.aspx?Make=Ford`,
    `${origin}/inventory/used/ford`,
    `${origin}/used-inventory/ford`,
    `${origin}/used-vehicles/ford`,
    `${origin}/inventory/used?make=Ford`,
    `${origin}/used-inventory/`,
    `${origin}/used-vehicles/`,
    `${origin}/inventory/used`,
    `${origin}/ford-for-sale`,
    `${origin}/cars-for-sale`,
    `${origin}/newandusedcars?clearall=1`,
  ];
}

function sitemapUrls(text: string, rootUrl: string): { inventory: string[]; details: string[] } {
  const matches = [...text.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map((match) => match[1].replace(/&amp;/g, "&").trim());
  const safe = [...new Set(matches.filter((value) => sameDealershipHost(value, rootUrl) && /(?:used|pre[-_]?owned)/i.test(value) && /ford/i.test(value)))];
  return {
    inventory: safe.filter((value) => !isVehicleDetailUrl(value)).slice(0, 20),
    details: safe.filter(isVehicleDetailUrl).slice(0, 1_000),
  };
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

function normalizedQueueKey(value: string): string {
  try {
    const parsed = new URL(value);
    parsed.hash = "";
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return value;
  }
}

function vinFromUrl(value: string): string {
  return value.match(/\b[A-HJ-NPR-Z0-9]{17}\b/i)?.[0]?.toUpperCase() ?? "";
}

function candidateKey(candidate: VehicleCandidate): string {
  return JSON.stringify([
    cleanText(candidate.vin, 100).toUpperCase(), candidate.method, candidate.sourceUrl,
    cleanText(candidate.year, 20), cleanText(candidate.make, 50), cleanText(candidate.model, 100), cleanText(candidate.mileage, 50),
  ]);
}

function exclusionKey(item: ExcludedVehicle): string {
  return `${item.vinCandidate.toUpperCase()}|${item.reason}|${item.sourceUrl}`;
}

function strongerMethod(current: InventoryMethod | undefined, incoming: InventoryMethod): InventoryMethod {
  return !current || METHOD_STRENGTH[incoming] > METHOD_STRENGTH[current] ? incoming : current;
}

function completeVehicleVinCount(vehicles: InventoryVehicle[]): number {
  return new Set(vehicles.filter((vehicle) => vehicle.vin && vehicle.year && vehicle.model && vehicle.mileage).map((vehicle) => vehicle.vin)).size;
}

async function expandDynamicInventory(page: Page, signal: AbortSignal): Promise<void> {
  const guard = new DynamicExpansionGuard(20, 2);
  while (guard.canContinue()) {
    throwIfCancelled(signal);
    const loadMore = page.getByRole("button", { name: /^(?:load|show|view) more(?: vehicles?| results?)?$/i }).first();
    const canClick = await loadMore.isVisible().catch(() => false) && await loadMore.isEnabled().catch(() => false);
    if (canClick) await loadMore.click({ timeout: 5_000 }).catch(() => undefined);
    else await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => undefined);
    await page.waitForTimeout(650);
    const overlay = await dismissNonEssentialOverlays(page);
    if (overlay.humanVerificationVisible) throw new InventorySiteError("The dealership displayed a human-verification page.", "blocked");
    const listingSignals = await page.locator("[data-vin], [data-vehicle-vin], .vehicle-card, .srp-card, .invMainCell, a[href*='/viewdetails/'], a[href*='/vdp/'], a[href*='/details/used-'], a[href*='/Inventory/Details/'], a[href*='/inventory/used-'], a[href*='/used-']").count().catch(() => 0);
    if (!guard.recordHeight(listingSignals)) break;
  }
}

async function waitForProtectedPageRecovery(page: Page): Promise<boolean> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const [title, body] = await Promise.all([
      page.title().catch(() => ""),
      page.locator("body").innerText().catch(() => ""),
    ]);
    const hostname = (() => { try { return new URL(page.url()).hostname; } catch { return ""; } })();
    const blockedText = /(?:access denied|forbidden|verify you are human|security challenge|unusual traffic|captcha)/i.test(`${title} ${body.slice(0, 4_000)}`);
    if (body.trim().length >= 300 && !blockedText && title.trim().toLowerCase() !== hostname.toLowerCase()) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

export class DealershipCrawler {
  constructor(
    private readonly browser: InventoryBrowserSession,
    private readonly registry = new InventoryAdapterRegistry(),
  ) {}

  async crawl(site: SubmittedWebsite, options: InventoryScrapeOptions, signal: AbortSignal, update: (value: CrawlUpdate) => void): Promise<SiteCrawlResult> {
    await assertPublicWebsiteUrl(site.normalizedUrl);
    throwIfCancelled(signal);
    const opened = await this.browser.openSite(site.normalizedUrl);
    const deadline = Date.now() + options.maximumMinutesPerSite * 60_000;
    const guard = new PaginationGuard(60, 3);
    const queue: string[] = [];
    const queued = new Set<string>();
    const detailUrls = new Set<string>();
    const vehicles: InventoryVehicle[] = [];
    const excluded: ExcludedVehicle[] = [];
    const candidateVins = new Set<string>();
    const evidenceSeen = new Set<string>();
    const warnings: string[] = [];
    let dealershipName = site.hostname;
    let reportedCount: number | undefined;
    let extractionMethod: SiteProgress["method"];
    let discoveredInventory = false;
    let sitemapChecked = false;

    const enqueue = (values: string[]): void => {
      for (const value of values) {
        if (!sameDealershipHost(value, site.normalizedUrl) || isVehicleDetailUrl(value) || /(?:^|[\/_-])new(?:[\/_-]|$)/i.test(new URL(value).pathname)) continue;
        const key = normalizedQueueKey(value);
        if (queued.has(key)) continue;
        queued.add(key);
        queue.push(value);
      }
    };

    const collect = (snapshot: PageSnapshot, detailPage = false): void => {
      const context = { submittedUrl: site.originalUrl, sourceUrl: snapshot.url, dealershipName, collectedAt: new Date().toISOString() };
      for (const extraction of this.registry.extract(snapshot, context)) {
        const method: InventoryMethod = detailPage ? "detail-page" : extraction.method;
        extractionMethod = strongerMethod(extractionMethod, method);
        for (const candidate of extraction.candidates) {
          if (detailPage) candidate.method = "detail-page";
          if (detailPage) {
            const fordPath = snapshot.url.match(/\/used\/Ford\/((?:19|20)\d{2})-Ford-/i);
            if (fordPath && !cleanText(candidate.year, 20)) candidate.year = fordPath[1];
            if (fordPath && !cleanText(candidate.make, 50)) candidate.make = "Ford";
          }
          if (detailPage && !cleanText(candidate.condition, 50)) candidate.condition = "used";
          if (!cleanText(candidate.condition, 50) && /(?:used|pre[-_]?owned)/i.test(`${candidate.sourceUrl} ${snapshot.url}`)) candidate.condition = "used";
          const evidence = candidateKey(candidate);
          if (evidenceSeen.has(evidence)) continue;
          evidenceSeen.add(evidence);
          const vin = cleanText(candidate.vin, 100).toUpperCase();
          if (vin && normalizedFordMake(candidate.make)) candidateVins.add(vin);
          const validated = validateVehicleCandidate(candidate);
          if (validated.vehicle) {
            if (validated.vehicle.condition === "new") {
              excluded.push({
                vinCandidate: validated.vehicle.vin,
                year: String(validated.vehicle.year),
                make: validated.vehicle.make,
                model: validated.vehicle.model,
                dealershipName: validated.vehicle.dealershipName,
                submittedUrl: validated.vehicle.submittedUrl,
                sourceUrl: validated.vehicle.sourceUrl,
                reason: "The listing is new inventory; this scraper run is used Ford only.",
                collectedAt: validated.vehicle.collectedAt,
              });
            } else vehicles.push(validated.vehicle);
          } else excluded.push(validated.excluded);
        }
      }
    };

    enqueue([site.normalizedUrl]);
    try {
      update({ status: "discovering" });
      while (queue.length) {
        throwIfCancelled(signal);
        if (Date.now() > deadline) throw new InventorySiteError("The dealership exceeded its configured processing time.", "timeout");
        const url = queue.shift()!;
        if (!guard.canVisit(url)) continue;
        guard.markVisited(url);
        const response = await opened.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch((error) => {
          throw new InventorySiteError(`The dealership page could not be loaded: ${error instanceof Error ? error.message : String(error)}`, "failed");
        });
        if ((response?.status() === 403 || response?.status() === 429) && !await waitForProtectedPageRecovery(opened.page)) {
          throw new InventorySiteError(`The dealership returned HTTP ${response.status()} and blocked or rate-limited access.`, "blocked");
        }
        if (response && response.status() >= 500) throw new InventorySiteError(`The dealership returned a temporary server error (HTTP ${response.status()}).`, "failed");
        if (response && response.status() >= 400 && response.status() !== 403 && response.status() !== 429) {
          if (guard.pagesVisited === 1 && response.status() === 404) {
            enqueue([`${new URL(site.normalizedUrl).origin}/`, ...guessedUsedFordInventoryUrls(site.normalizedUrl)]);
          }
          continue;
        }
        assertSafeLoadedPage(opened.page, site.normalizedUrl, response);
        await opened.page.waitForTimeout(450);
        const overlay = await dismissNonEssentialOverlays(opened.page);
        if (overlay.humanVerificationVisible) throw new InventorySiteError("The dealership displayed an access-blocked or human-verification page.", "blocked");
        let snapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson()) as PageSnapshot;
        const failure = pageFailureKind(snapshot);
        if (failure === "blocked") throw new InventorySiteError("The dealership displayed an access-blocked or human-verification page.", "blocked");
        if (failure === "temporary") throw new InventorySiteError("The dealership displayed a temporary troubleshooting page.", "failed");
        dealershipName = dealershipName === site.hostname ? dealershipNameFromSnapshot(snapshot) : dealershipName;
        update({ status: "processing", dealershipName, pagesProcessed: guard.pagesVisited });

        if (!isUsedFordInventoryPage(snapshot, url)) {
          if (discoveredInventory || guard.pagesVisited >= 12) {
            queue.splice(0, queue.length);
            continue;
          }
          const inventoryLinks = discoverInventoryLinks(snapshot, site.normalizedUrl);
          if (guard.pagesVisited === 1) enqueue(guessedUsedFordInventoryUrls(site.normalizedUrl));
          enqueue(inventoryLinks.slice(0, 4));
          if (!sitemapChecked && !inventoryLinks.length) {
            sitemapChecked = true;
            const sitemapUrl = new URL("/sitemap.xml", site.normalizedUrl).toString();
            const sitemap = await this.browser.fetchPublicText(opened.context, sitemapUrl).catch(() => "");
            const discovered = sitemapUrls(sitemap, site.normalizedUrl);
            enqueue(discovered.inventory);
            discovered.details.forEach((value) => detailUrls.add(value));
          }
          continue;
        }

        const scopedLinks = discoverInventoryLinks(snapshot, site.normalizedUrl).filter(isUsedFordScopeUrl);
        const loadedUrl = new URL(opened.page.url());
        if (/\/searchused\.aspx$/i.test(loadedUrl.pathname) && !isUsedFordScopeUrl(loadedUrl.toString())) {
          loadedUrl.searchParams.set("Make", "Ford");
          queue.splice(0, queue.length);
          enqueue([loadedUrl.toString()]);
          continue;
        }
        if (!isUsedFordScopeUrl(url) && scopedLinks.length) {
          queue.splice(0, queue.length);
          enqueue(scopedLinks.slice(0, 4));
          continue;
        }

        // Once the correct used-inventory branch is found, discard homepage,
        // specials, and other exploratory links that were queued earlier.
        queue.splice(0, queue.length);
        discoveredInventory = true;
        if (hasLoadMoreControl(snapshot) || /inventory|vehicles|cars/i.test(`${url} ${snapshot.title}`)) {
          await expandDynamicInventory(opened.page, signal);
          snapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson()) as PageSnapshot;
        }
        const pageSnapshots = [snapshot];
        const snapshotKey = (value: PageSnapshot): string => value.cards.map((card) => card.href || card.attributes["data-vin"] || card.text.slice(0, 120)).join("|");
        const dynamicKeys = new Set([snapshotKey(snapshot)]);
        const expectedOnPage = reportedInventoryCount(snapshot);
        if (isUsedFordScopeUrl(url) && expectedOnPage && expectedOnPage > snapshot.cards.length) {
          // DealerOn inventory pages sometimes paginate with a JavaScript-only
          // “Next” link whose href is '#'. Capture each rendered page in the
          // same browser tab instead of repeatedly refreshing or guessing URLs.
          for (let pageIndex = 0; pageIndex < 50; pageIndex += 1) {
            throwIfCancelled(signal);
            const next = opened.page.getByRole("link", { name: /^Next(?:\s+Next Page|\s+Page)?$/i }).first();
            const [visible, enabled, ariaDisabled, className] = await Promise.all([
              next.isVisible().catch(() => false),
              next.isEnabled().catch(() => false),
              next.getAttribute("aria-disabled").catch(() => null),
              next.getAttribute("class").catch(() => ""),
            ]);
            if (!visible || !enabled || ariaDisabled === "true" || /\bdisabled\b/i.test(className ?? "")) break;
            await next.click({ timeout: 5_000 }).catch(() => undefined);
            await opened.page.waitForTimeout(900);
            const overlayAfterPage = await dismissNonEssentialOverlays(opened.page);
            if (overlayAfterPage.humanVerificationVisible) throw new InventorySiteError("The dealership displayed a human-verification page.", "blocked");
            const nextSnapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson()) as PageSnapshot;
            const nextKey = snapshotKey(nextSnapshot);
            if (!nextKey || dynamicKeys.has(nextKey)) break;
            dynamicKeys.add(nextKey);
            pageSnapshots.push(nextSnapshot);
            if (pageSnapshots.reduce((total, value) => total + value.cards.length, 0) >= expectedOnPage) break;
          }
        }
        const before = candidateVins.size;
        for (const renderedSnapshot of pageSnapshots) collect(renderedSnapshot);
        const after = candidateVins.size;
        const pageFordScoped = isUsedFordScopeUrl(url) || /\bused\s+ford\s+inventory\b/i.test(`${snapshot.title} ${snapshot.bodyText.slice(0, 4_000)}`);
        if (pageFordScoped) reportedCount = Math.max(reportedCount ?? 0, reportedInventoryCount(snapshot) ?? 0) || reportedCount;
        for (const renderedSnapshot of pageSnapshots) {
          for (const detail of discoverDetailLinks(renderedSnapshot, site.normalizedUrl)) {
            if (/ford/i.test(detail) || candidateVins.has(vinFromUrl(detail))) detailUrls.add(detail);
          }
          for (const card of renderedSnapshot.cards) {
            if (/\b(?:19|20)\d{2}\s+Ford\b/i.test(card.text) && isVehicleDetailUrl(card.href)) detailUrls.add(card.href);
          }
        }
        const reportedListingComplete = reportedCount !== undefined && completeVehicleVinCount(vehicles) >= reportedCount;
        if (guard.recordGrowth(before, after) && !reportedListingComplete) {
          enqueue(discoverPaginationLinks(snapshot, site.normalizedUrl).filter((link) => !isVehicleDetailUrl(link)));
        }
        update({
          status: "processing",
          dealershipName,
          pagesProcessed: guard.pagesVisited,
          listingsDiscovered: candidateVins.size,
          validFordVins: vehicles.length,
          excluded: excluded.length,
          method: extractionMethod,
        });
      }

      const listingAlreadyComplete = reportedCount !== undefined && completeVehicleVinCount(vehicles) >= reportedCount;
      for (const detailUrl of listingAlreadyComplete ? [] : [...detailUrls].slice(0, 1_000)) {
        throwIfCancelled(signal);
        if (Date.now() > deadline || !guard.canVisit(detailUrl)) break;
        const linkedVin = vinFromUrl(detailUrl);
        if (linkedVin && vehicles.some((vehicle) => vehicle.vin === linkedVin && vehicle.model && vehicle.year && vehicle.mileage)) continue;
        guard.markVisited(detailUrl);
        const response = await opened.page.goto(detailUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
        if (!response?.ok()) continue;
        assertSafeLoadedPage(opened.page, site.normalizedUrl, response);
        await opened.page.waitForTimeout(350);
        const overlay = await dismissNonEssentialOverlays(opened.page);
        if (overlay.humanVerificationVisible) throw new InventorySiteError("The dealership displayed an access-blocked or human-verification page.", "blocked");
        const snapshot = await opened.page.evaluate(collectInventoryPageSnapshot, opened.takePublicJson()) as PageSnapshot;
        collect(snapshot, true);
        update({ status: "processing", pagesProcessed: guard.pagesVisited, listingsDiscovered: candidateVins.size, validFordVins: vehicles.length, excluded: excluded.length });
      }

      update({ status: "validating", dealershipName });
      const deduplicated = deduplicateVehicles(vehicles);
      const validVins = new Set(deduplicated.vehicles.map((vehicle) => vehicle.vin));
      const uniqueExcluded = [...new Map(excluded.filter((item) => !validVins.has(item.vinCandidate.toUpperCase())).map((item) => [exclusionKey(item), item])).values()];
      const recognized = deduplicated.vehicles.length + uniqueExcluded.length;
      if (reportedCount !== undefined && reportedCount > deduplicated.vehicles.length) {
        warnings.push(`The Ford-used page reported ${reportedCount} vehicles, but ${deduplicated.vehicles.length} unique valid Ford VINs were collected. The scrape may be incomplete.`);
      }
      if (!deduplicated.vehicles.length && reportedCount !== 0) {
        const reason = discoveredInventory || candidateVins.size ? "Used inventory was found, but no complete valid Ford VIN records were available." : "The website did not expose a recognizable used Ford inventory page or a confirmed zero-result state.";
        throw new InventorySiteError(reason, "manual-review");
      }
      return {
        dealershipName,
        vehicles: deduplicated.vehicles,
        excluded: uniqueExcluded,
        pagesProcessed: guard.pagesVisited,
        listingsDiscovered: Math.max(candidateVins.size, recognized),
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
