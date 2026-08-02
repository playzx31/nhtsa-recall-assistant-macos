import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it } from "vitest";
import { InventoryWorkbookExporter } from "../../src/inventory-scraper/main/exporter";
import { WorkbookService } from "../../src/main/services/workbook";
import type { InventoryJobSnapshot } from "../../src/inventory-scraper/shared/contracts";
import { validateVehicleCandidate } from "../../src/inventory-scraper/shared/vehicle";

const directories: string[] = [];
async function temporaryDirectory(): Promise<string> { const value = await fs.mkdtemp(path.join(os.tmpdir(), "inventory-export-")); directories.push(value); return value; }
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))); });

describe("Recall Tester-compatible inventory export", () => {
  it("writes the exact primary worksheet, text VINs, safe cells, and re-imports without editing", async () => {
    const root = await temporaryDirectory();
    const vehicle = validateVehicleCandidate({
      vin: "2FMPK4G93HBC32473", year: 2017, make: "Ford", model: "Edge", trim: "SEL", stockNumber: "0012", dealershipName: "=BAD()",
      submittedUrl: "https://dealer.example/", sourceUrl: "https://dealer.example/edge", method: "json-ld",
    }).vehicle!;
    const snapshot: InventoryJobSnapshot = {
      id: "test", status: "completed", updatedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
      sites: [{ id: "site", submittedUrl: "https://dealer.example/", normalizedUrl: "https://dealer.example/", dealershipName: "Example Ford", status: "complete", method: "json-ld", pagesProcessed: 2, reportedInventoryCount: 1, listingsDiscovered: 1, validFordVins: 1, excluded: 0, duplicatesMerged: 0, retryCount: 0, warnings: [] }],
      vehicles: [vehicle], excluded: [], counts: { websitesTotal: 1, websitesCompleted: 1, websitesWarning: 0, websitesFailed: 0, fordVehicles: 1, validVins: 1, duplicatesMerged: 0, excluded: 0 }, logs: [], incomplete: false, canResume: false,
    };
    const result = await new InventoryWorkbookExporter().export(snapshot, root, "dealer inventory.xlsx");
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(result.outputPath);
    const inventory = workbook.worksheets[0];
    expect(inventory.name).toBe("Inventory");
    expect(inventory.getRow(1).values).toEqual([undefined, "location", "vin", "unit number", "model", "year", "recalls", "advance notice", "customer satisfaction"]);
    expect(inventory.getCell("A2").value).toBe("'=BAD()");
    expect(inventory.getCell("B2").value).toBe("2FMPK4G93HBC32473");
    expect(inventory.getCell("B2").numFmt).toBe("@");
    expect(inventory.getCell("C2").value).toBe("0012");
    expect(inventory.getCell("F2").value).toBe("");
    const recallReader = new WorkbookService();
    const inspection = await recallReader.inspect(result.outputPath);
    expect(inspection.sheets[0]).toMatchObject({ name: "Inventory", validVins: 1, invalidVins: 0, fordReady: true });
    expect(await recallReader.records(result.outputPath, "Inventory")).toEqual([{ row: 2, vin: "2FMPK4G93HBC32473", rawVin: "2FMPK4G93HBC32473" }]);
    expect(workbook.getWorksheet("Vehicle Details")).toBeDefined();
    const usedFordList = workbook.getWorksheet("Used Ford List")!;
    expect(usedFordList.getRow(1).values).toEqual([undefined, "vin", "vehicle", "year", "mileage"]);
    expect(usedFordList.getCell("A2").value).toBe("2FMPK4G93HBC32473");
    expect(usedFordList.getCell("B2").value).toBe("Ford Edge SEL");
    expect(usedFordList.getCell("D2").value).toBe("");
    expect(workbook.getWorksheet("Needs Review")).toBeDefined();
    expect(workbook.getWorksheet("Scrape Report")).toBeDefined();
    expect(JSON.parse(await fs.readFile(result.reportPath, "utf8"))).toMatchObject({ incomplete: false, exportedVins: ["2FMPK4G93HBC32473"] });
  });
});
