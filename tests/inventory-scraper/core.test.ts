import { describe, expect, it } from "vitest";
import { assertPublicWebsiteUrl, diagnosticUrl, isPrivateOrUnsafeIp, normalizeDealershipUrl, sameDealershipHost, validateWebsiteInputs } from "../../src/inventory-scraper/shared/url-policy";
import { deduplicateVehicles, mergeDuplicateVehicles, normalizedFordMake, safeSpreadsheetText, validateVehicleCandidate } from "../../src/inventory-scraper/shared/vehicle";
import type { InventoryVehicle, VehicleCandidate } from "../../src/inventory-scraper/shared/contracts";
import { parseSimpleCsv } from "../../src/inventory-scraper/main/url-import";
import { guessedUsedFordInventoryUrls } from "../../src/inventory-scraper/main/crawler";

const base: VehicleCandidate = {
  vin: "2FMPK4G93HBC32473",
  year: 2017,
  make: "Ford",
  model: "Edge",
  submittedUrl: "https://dealer.example/",
  sourceUrl: "https://dealer.example/vehicle/1",
  method: "json-ld",
};

describe("inventory website policy", () => {
  it("prioritizes a filtered used-Ford route when starting from a dealership homepage", () => {
    const guesses = guessedUsedFordInventoryUrls("https://dealer.example/");
    expect(guesses[0]).toBe("https://dealer.example/searchused.aspx?Make=Ford");
    expect(guesses).toContain("https://dealer.example/inventory/used/ford");
    expect(guesses).toContain("https://dealer.example/searchused.aspx?Make=Ford");
    expect(guesses).toContain("https://dealer.example/ford-for-sale");
    expect(guesses).toContain("https://dealer.example/cars-for-sale");
  });
  it("parses simple quoted CSV website lists without executing cell content", () => {
    expect(parseSimpleCsv('name,url\r\n"Dealer, North",https://north.example/inventory\r\n')).toEqual([["name", "url"], ["Dealer, North", "https://north.example/inventory"]]);
  });
  it("normalizes safe dealership URLs and removes fragments", () => {
    expect(normalizeDealershipUrl(" Dealer.Example/inventory#used ")).toEqual({
      originalUrl: "Dealer.Example/inventory#used",
      normalizedUrl: "https://dealer.example/inventory",
      hostname: "dealer.example",
    });
  });

  it("rejects unsafe protocols, credentials, localhost, and private IPs", () => {
    for (const value of ["file:///c:/secret", "ftp://dealer.example", "https://name:pass@dealer.example", "http://localhost", "http://192.168.1.4"]) {
      expect(() => normalizeDealershipUrl(value)).toThrow();
    }
    expect(isPrivateOrUnsafeIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrUnsafeIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrUnsafeIp("8.8.8.8")).toBe(false);
  });

  it("rechecks DNS resolution before navigation", async () => {
    await expect(assertPublicWebsiteUrl("https://dealer.example", async () => ["10.0.0.5"])).rejects.toThrow(/private-network/);
    await expect(assertPublicWebsiteUrl("https://dealer.example", async () => ["203.0.113.20"])).resolves.toMatchObject({ hostname: "dealer.example" });
  });

  it("deduplicates exact URLs and warns about repeated domains", () => {
    const result = validateWebsiteInputs(["dealer.example/new", "https://dealer.example/new", "https://dealer.example/used"]);
    expect(result.accepted).toHaveLength(2);
    expect(result.duplicateUrls).toEqual(["https://dealer.example/new"]);
    expect(result.accepted.every((site) => site.domainDuplicate)).toBe(true);
  });

  it("keeps discovery on the submitted dealership host and its subdomains", () => {
    expect(sameDealershipHost("https://www.dealer.example/inventory", "https://dealer.example")).toBe(true);
    expect(sameDealershipHost("https://inventory.dealer.example/used", "https://dealer.example")).toBe(true);
    expect(sameDealershipHost("https://example/inventory", "https://dealer.example")).toBe(false);
    expect(sameDealershipHost("https://evil.example/inventory", "https://dealer.example")).toBe(false);
  });

  it("redacts query values from diagnostic website addresses", () => {
    expect(diagnosticUrl("https://dealer.example/inventory?token=secret&condition=used#results"))
      .toBe("https://dealer.example/inventory?token=%5Bredacted%5D&condition=%5Bredacted%5D");
  });
});

describe("Ford vehicle validation and deduplication", () => {
  it("accepts only explicit Ford evidence and reuses the strict VIN validator", () => {
    expect(validateVehicleCandidate({ ...base, make: "Ford Motor Company" }).vehicle?.make).toBe("Ford");
    expect(validateVehicleCandidate({ ...base, make: "Lincoln" }).excluded?.reason).toMatch(/Ford make evidence/);
    expect(validateVehicleCandidate({ ...base, vin: "2FMPK4G93HBC3247I" }).excluded?.reason).toMatch(/invalid character/);
    expect(normalizedFordMake("FORD")).toBe("Ford");
  });

  it("excludes missing required year or model data", () => {
    expect(validateVehicleCandidate({ ...base, year: "unknown" }).excluded?.reason).toMatch(/model year/);
    expect(validateVehicleCandidate({ ...base, model: "" }).excluded?.reason).toMatch(/model was not available/);
  });

  it("neutralizes spreadsheet formulas and illegal control characters", () => {
    expect(safeSpreadsheetText("=HYPERLINK(\"bad\")")).toBe("'=HYPERLINK(\"bad\")");
    expect(safeSpreadsheetText("Ford\u0000 Edge")).toBe("Ford Edge");
  });

  it("merges duplicate VINs, keeps the stronger record, and records conflicts", () => {
    const first = validateVehicleCandidate({ ...base, model: "Edge", trim: "SEL", method: "generic-card" }).vehicle!;
    const second = validateVehicleCandidate({ ...base, model: "Edge", trim: "Titanium", stockNumber: "A100", method: "detail-page", sourceUrl: "https://dealer.example/vehicle/detail" }).vehicle!;
    const merged = mergeDuplicateVehicles(first, second);
    expect(merged.trim).toBe("Titanium");
    expect(merged.stockNumber).toBe("A100");
    expect(merged.sourceUrls).toHaveLength(2);
    expect(merged.conflicts.some((conflict) => conflict.field === "trim")).toBe(true);
    const all = deduplicateVehicles([first, second] as InventoryVehicle[]);
    expect(all.vehicles).toHaveLength(1);
    expect(all.duplicatesMerged).toBe(1);
  });
});
