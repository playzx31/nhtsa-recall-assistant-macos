import { readFile } from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { InventoryAdapterRegistry } from "../../src/inventory-scraper/main/adapters/registry";
import { extractCandidatesFromUnknown } from "../../src/inventory-scraper/main/adapters/structured-data";
import type { PageSnapshot } from "../../src/inventory-scraper/main/adapters/types";
import { collectInventoryPageSnapshot } from "../../src/inventory-scraper/main/page-snapshot";
import { dealershipNameFromSnapshot, discoverDetailLinks, discoverInventoryLinks, discoverPaginationLinks, hasLoadMoreControl, isUsedFordInventoryPage, isUsedFordScopeUrl, isVehicleDetailUrl, pageFailureKind, reportedInventoryCount } from "../../src/inventory-scraper/main/discovery";
import { DynamicExpansionGuard, PaginationGuard } from "../../src/inventory-scraper/main/pagination";
import { validateVehicleCandidate } from "../../src/inventory-scraper/shared/vehicle";

async function fixture(name: string, url = "https://dealer.example/inventory"): Promise<PageSnapshot> {
  const html = await readFile(path.join(__dirname, "fixtures", name), "utf8");
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  return dom.window.eval(`(${collectInventoryPageSnapshot.toString()})([])`) as PageSnapshot;
}

describe("inventory extraction adapters", () => {
  it("extracts JSON-LD vehicles and preserves source fields", async () => {
    const snapshot = await fixture("json-ld-inventory.html");
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: dealershipNameFromSnapshot(snapshot), collectedAt: "2026-07-31T00:00:00.000Z" };
    const results = new InventoryAdapterRegistry().extract(snapshot, context);
    const candidates = results.flatMap((result) => result.candidates);
    expect(candidates).toHaveLength(2);
    const validated = candidates.map(validateVehicleCandidate);
    expect(validated.filter((item) => item.vehicle)).toHaveLength(1);
    expect(validated.find((item) => item.vehicle)?.vehicle?.trim).toBe("SEL");
    expect(reportedInventoryCount(snapshot)).toBe(2);
    expect(discoverPaginationLinks(snapshot, snapshot.url)).toEqual(["https://dealer.example/inventory?page=2"]);
  });

  it("extracts generic cards, detail links, and load-more controls", async () => {
    const snapshot = await fixture("generic-cards.html");
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: dealershipNameFromSnapshot(snapshot), collectedAt: "2026-07-31T00:00:00.000Z" };
    const candidates = new InventoryAdapterRegistry().extract(snapshot, context).flatMap((result) => result.candidates);
    const ford = candidates.map(validateVehicleCandidate).find((item) => item.vehicle)?.vehicle;
    expect(ford).toMatchObject({ vin: "1FTFX1EF7HKE23408", year: 2017, model: "F-150", stockNumber: "A100" });
    expect(discoverDetailLinks(snapshot, snapshot.url)).toContain("https://dealer.example/inventory/used/2017-ford-f-150-a100");
    expect(hasLoadMoreControl(snapshot)).toBe(true);
  });

  it("lifts repeated VIN widgets to complete used-Ford cards without duplicating listings", async () => {
    const snapshot = await fixture("used-ford-srp.html", "https://dealer.example/inventory/used/ford?paymenttype=cash");
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: dealershipNameFromSnapshot(snapshot), collectedAt: "2026-08-02T00:00:00.000Z" };
    const candidates = new InventoryAdapterRegistry().extract(snapshot, context).flatMap((result) => result.candidates);
    const vehicles = candidates.map(validateVehicleCandidate).flatMap((result) => result.vehicle ? [result.vehicle] : []);
    expect(snapshot.cards).toHaveLength(2);
    expect(vehicles).toHaveLength(2);
    expect(vehicles.map((vehicle) => ({ vin: vehicle.vin, model: vehicle.model, mileage: vehicle.mileage, condition: vehicle.condition }))).toEqual([
      { vin: "2FMPK4G93HBC32473", model: "Edge SEL", mileage: "68,210 Miles", condition: "used" },
      { vin: "1FTFW1E54PKG14776", model: "F-150 Lariat", mileage: "21,450 Miles", condition: "used" },
    ]);
    expect(reportedInventoryCount(snapshot)).toBe(2);
    expect(isUsedFordInventoryPage(snapshot)).toBe(true);
    expect(isUsedFordScopeUrl(snapshot.url)).toBe(true);
    expect(discoverDetailLinks(snapshot, snapshot.url)).toHaveLength(2);
    expect(discoverInventoryLinks(snapshot, snapshot.url)).toEqual(["https://dealer.example/inventory/used/ford"]);
  });

  it("joins sibling VIN and mileage fields inside Lakeside inventory panels", async () => {
    const snapshot = await fixture("lakeside-inventory.html", "https://www.lakesideautoinc.com/view-inventory/ford?make=Ford");
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: dealershipNameFromSnapshot(snapshot), collectedAt: "2026-08-02T00:00:00.000Z" };
    const candidates = new InventoryAdapterRegistry().extract(snapshot, context).flatMap((result) => result.candidates);
    expect(snapshot.cards).toHaveLength(3);
    expect(candidates).toMatchObject([
      { vin: "3FADP4CJ7BM127441", year: "2011", make: "Ford", model: "Fiesta", trim: "SEL", mileage: "106,069 miles", condition: "used" },
      { vin: "NM0LS7E78F1179586", year: "2015", make: "Ford", model: "Transit Connect", trim: "XL", mileage: "209,036 miles", condition: "used" },
      { vin: "1FADP3K2XGL261910", year: "2016", make: "Ford", model: "Focus", trim: "SE", mileage: "83,383 miles", condition: "used" },
    ]);
    expect(candidates.map(validateVehicleCandidate).filter((result) => result.vehicle)).toHaveLength(3);
    expect(reportedInventoryCount(snapshot)).toBe(5);
    expect(isUsedFordScopeUrl(snapshot.url)).toBe(true);
  });

  it("extracts JavaScript application state and bounded public JSON responses", async () => {
    const snapshot = await fixture("inline-json-inventory.html");
    snapshot.publicJson.push({ results: [{ vin: "2FMPK4G95HBC32474", year: 2017, make: "Ford", model: "Edge", stockNumber: "API-7" }] });
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: dealershipNameFromSnapshot(snapshot), collectedAt: "2026-07-31T00:00:00.000Z" };
    const candidates = new InventoryAdapterRegistry().extract(snapshot, context).flatMap((result) => result.candidates);
    const vehicles = candidates.map(validateVehicleCandidate).flatMap((result) => result.vehicle ? [result.vehicle] : []);
    expect(vehicles.map((vehicle) => vehicle.vin)).toEqual(expect.arrayContaining(["2FMPK4G95HBC32474", "1FMSK8BH1LGC98182"]));
    expect(vehicles.find((vehicle) => vehicle.vin === "2FMPK4G95HBC32474")?.method).toBe("public-json");
  });

  it("extracts DealerOn Vehicle-prefixed public inventory records", () => {
    const context = { submittedUrl: "https://dealer.example/searchused.aspx?Make=Ford", sourceUrl: "https://dealer.example/searchused.aspx?Make=Ford", dealershipName: "Dealer", collectedAt: "2026-08-02T00:00:00.000Z" };
    const candidates = extractCandidatesFromUnknown({ VehicleCard: {
      VehicleVin: "1FMCU9J91LUA40230", VehicleYear: 2020, VehicleMake: "Ford", VehicleModel: "Escape", VehicleTrim: "Titanium",
      VehicleMileage: 115734, VehicleStockNumber: "PT91115A", VehicleType: "used", VehicleDetailUrl: "https://dealer.example/used-2020-Ford-Escape-1FMCU9J91LUA40230",
    } }, context, "public-json");
    expect(candidates.map(validateVehicleCandidate).find((result) => result.vehicle)?.vehicle).toMatchObject({
      vin: "1FMCU9J91LUA40230", year: 2020, model: "Escape", trim: "Titanium", mileage: "115734", condition: "used",
    });
  });

  it("recognizes DealerOn searchused pages and extracts their Ford cards", async () => {
    const snapshot = await fixture("dealeron-searchused.html", "https://www.maticktoyota.com/searchused.aspx?Make=Ford");
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: "Matick Toyota", collectedAt: "2026-08-02T00:00:00.000Z" };
    const vehicles = new InventoryAdapterRegistry().extract(snapshot, context).flatMap((result) => result.candidates).map(validateVehicleCandidate).flatMap((result) => result.vehicle ? [result.vehicle] : []);
    expect(isUsedFordInventoryPage(snapshot)).toBe(true);
    expect(isUsedFordScopeUrl(snapshot.url)).toBe(true);
    expect(vehicles).toMatchObject([{ vin: "3FAHP0HA3AR310095", year: 2010, model: "Fusion SE", mileage: "172,156 mi" }]);
  });

  it("extracts Overfuel VINs from used-Ford detail links inside srp cards", async () => {
    const snapshot = await fixture("overfuel-srp.html", "https://www.victorymotorsonline.com/used-cars-in-chesterfield-mi");
    const context = { submittedUrl: snapshot.url, sourceUrl: snapshot.url, dealershipName: "Victory Motors Chesterfield", collectedAt: "2026-08-02T00:00:00.000Z" };
    const vehicle = new InventoryAdapterRegistry().extract(snapshot, context).flatMap((result) => result.candidates).map(validateVehicleCandidate).find((result) => result.vehicle)?.vehicle;
    expect(vehicle).toMatchObject({ vin: "2FMPK4J94RBA96560", year: 2024, model: "Edge SEL", mileage: "68,503 miles", condition: "used" });
    expect(isVehicleDetailUrl(vehicle!.sourceUrl)).toBe(true);
  });

  it("extracts Dealer Car Search inventory rows and standalone Ford detail pages", async () => {
    const listing = await fixture("dealer-search-invmain.html", "https://vinsonmotorsllc.com/newandusedcars?clearall=1");
    const listingContext = { submittedUrl: listing.url, sourceUrl: listing.url, dealershipName: "Vinson Motors", collectedAt: "2026-08-02T00:00:00.000Z" };
    const listingCandidates = new InventoryAdapterRegistry().extract(listing, listingContext).flatMap((result) => result.candidates);
    const listingVehicle = listingCandidates.map(validateVehicleCandidate).find((result) => result.vehicle)?.vehicle;
    expect(listingVehicle).toMatchObject({ vin: "1FTFW1E53KKC72584", year: 2019, mileage: "69,799" });

    const detail = await fixture("ford-detail-page.html", "https://metrowholesaleoutlet.com/vdp/22923286/Used-2014-Ford-Escape-Titanium-4WD-for-sale-in-Clinton-Twp-MI-48036");
    const detailContext = { submittedUrl: detail.url, sourceUrl: detail.url, dealershipName: "Metro Wholesale Outlet", collectedAt: "2026-08-02T00:00:00.000Z" };
    const detailVehicle = new InventoryAdapterRegistry().extract(detail, detailContext).flatMap((result) => result.candidates).map(validateVehicleCandidate).find((result) => result.vehicle)?.vehicle;
    expect(detailVehicle).toMatchObject({ vin: "1FMCU9J94EUA37339", year: 2014, model: "Escape Titanium 4WD", mileage: "175,136", method: "detail-page" });
  });

  it("lifts anonymous Ford listing wrappers around UUID detail links", async () => {
    const snapshot = await fixture("anonymous-detail-card.html", "https://www.465cars.com/ford-for-sale");
    expect(snapshot.cards).toHaveLength(1);
    expect(snapshot.cards[0].text).toContain("1985 Ford Thunderbird");
    expect(snapshot.cards[0].text).toContain("21,270 miles");
    expect(isVehicleDetailUrl(snapshot.cards[0].href)).toBe(true);
    expect(isUsedFordScopeUrl(snapshot.url)).toBe(true);
  });

  it("distinguishes blocked pages from successful zero inventory", async () => {
    expect(pageFailureKind(await fixture("blocked.html"))).toBe("blocked");
    const empty = await fixture("zero-inventory.html");
    expect(pageFailureKind(empty)).toBeNull();
    expect(reportedInventoryCount(empty)).toBe(0);
  });
});

describe("bounded pagination", () => {
  it("prevents repeated pages and stops after no-growth cycles", () => {
    const guard = new PaginationGuard(2, 2);
    expect(guard.canVisit("https://dealer.example/inventory?page=1#top")).toBe(true);
    guard.markVisited("https://dealer.example/inventory?page=1");
    expect(guard.canVisit("https://dealer.example/inventory?page=1#other")).toBe(false);
    expect(guard.recordGrowth(1, 1)).toBe(true);
    expect(guard.recordGrowth(1, 1)).toBe(false);
    guard.markVisited("https://dealer.example/inventory?page=2");
    expect(guard.canVisit("https://dealer.example/inventory?page=3")).toBe(false);
  });

  it("bounds load-more and infinite-scroll work after repeated no-growth cycles", () => {
    const guard = new DynamicExpansionGuard(30, 3);
    expect(guard.recordHeight(1_000)).toBe(true);
    expect(guard.recordHeight(1_000)).toBe(true);
    expect(guard.recordHeight(1_000)).toBe(true);
    expect(guard.recordHeight(1_000)).toBe(false);
    expect(guard.canContinue()).toBe(false);
  });
});
