import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import type { InventoryExportResult, InventoryJobSnapshot, InventoryVehicle } from "../shared/contracts";
import { safeSpreadsheetText } from "../shared/vehicle";
import { diagnosticUrl } from "../shared/url-policy";
import { WorkbookService } from "../../main/services/workbook";

const HEADER_FILL = "FF25314D";
const HEADER_FONT = "FFFFFFFF";

function safeFileName(value: string): string {
  const name = value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-").replace(/[. ]+$/g, "").trim().slice(0, 160);
  if (!name) throw new Error("Enter a valid output filename.");
  return name.toLowerCase().endsWith(".xlsx") ? name : `${name}.xlsx`;
}

function styleSheet(sheet: ExcelJS.Worksheet, widths: number[]): void {
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: HEADER_FONT } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
  header.alignment = { vertical: "middle" };
  header.height = 22;
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
  widths.forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
}

function inventoryRows(vehicles: InventoryVehicle[]): Array<Array<string | number>> {
  return vehicles.filter((vehicle) => vehicle.included).map((vehicle) => [
    safeSpreadsheetText(vehicle.dealershipName), vehicle.vin, safeSpreadsheetText(vehicle.stockNumber), safeSpreadsheetText(vehicle.model), vehicle.year, "", "", "",
  ]);
}

export class InventoryWorkbookExporter {
  constructor(private readonly workbookReader = new WorkbookService()) {}

  async export(snapshot: InventoryJobSnapshot, outputDirectory: string, requestedFileName: string): Promise<InventoryExportResult> {
    if (!outputDirectory) throw new Error("Choose an output folder before exporting.");
    const vehicles = snapshot.vehicles.filter((vehicle) => vehicle.included);
    if (!vehicles.length) throw new Error("There are no included Ford vehicles to export.");
    await fs.mkdir(outputDirectory, { recursive: true });
    const fileName = safeFileName(requestedFileName);
    const parsed = path.parse(fileName);
    let outputPath = path.join(outputDirectory, fileName);
    if (await fs.access(outputPath).then(() => true).catch(() => false)) {
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      outputPath = path.join(outputDirectory, `${parsed.name}-${timestamp}.xlsx`);
    }
    const reportPath = outputPath.replace(/\.xlsx$/i, "-scrape-report.json");
    const temp = path.join(path.dirname(outputPath), `${path.basename(outputPath, ".xlsx")}.writing.xlsx`);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "NHTSA Recall Assistant - Inventory Scraper";
    workbook.created = new Date();

    const inventory = workbook.addWorksheet("Inventory");
    inventory.addRow(["location", "vin", "unit number", "model", "year", "recalls", "advance notice", "customer satisfaction"]);
    inventory.addRows(inventoryRows(vehicles));
    styleSheet(inventory, [24, 22, 18, 22, 10, 18, 20, 24]);
    for (let row = 2; row <= inventory.rowCount; row += 1) inventory.getCell(row, 2).numFmt = "@";

    const usedFordList = workbook.addWorksheet("Used Ford List");
    usedFordList.addRow(["vin", "vehicle", "year", "mileage"]);
    for (const vehicle of vehicles) usedFordList.addRow([
      vehicle.vin,
      safeSpreadsheetText([vehicle.make, vehicle.model, vehicle.trim].filter(Boolean).join(" ")),
      vehicle.year,
      safeSpreadsheetText(vehicle.mileage),
    ]);
    styleSheet(usedFordList, [22, 34, 10, 16]);
    for (let row = 2; row <= usedFordList.rowCount; row += 1) usedFordList.getCell(row, 1).numFmt = "@";

    const details = workbook.addWorksheet("Vehicle Details");
    details.addRow(["vin", "year", "make", "model", "trim", "stock number", "condition", "mileage", "exterior color", "interior color", "price", "body style", "drivetrain", "engine", "transmission", "dealership", "submitted website", "source pages", "collected at", "method", "warnings", "conflicts", "included"]);
    for (const vehicle of snapshot.vehicles) details.addRow([
      vehicle.vin, vehicle.year, vehicle.make, safeSpreadsheetText(vehicle.model), safeSpreadsheetText(vehicle.trim), safeSpreadsheetText(vehicle.stockNumber), vehicle.condition,
      safeSpreadsheetText(vehicle.mileage), safeSpreadsheetText(vehicle.exteriorColor), safeSpreadsheetText(vehicle.interiorColor), safeSpreadsheetText(vehicle.price), safeSpreadsheetText(vehicle.bodyStyle),
      safeSpreadsheetText(vehicle.drivetrain), safeSpreadsheetText(vehicle.engine), safeSpreadsheetText(vehicle.transmission), safeSpreadsheetText(vehicle.dealershipName),
      safeSpreadsheetText(vehicle.submittedUrl), safeSpreadsheetText(vehicle.sourceUrls.join(" | ")), vehicle.collectedAt, vehicle.method, safeSpreadsheetText(vehicle.warnings.join(" | ")),
      safeSpreadsheetText(vehicle.conflicts.map((conflict) => `${conflict.field}: kept ${conflict.kept}; rejected ${conflict.rejected}`).join(" | ")), vehicle.included ? "Yes" : "No",
    ]);
    styleSheet(details, [22, 10, 12, 22, 18, 18, 12, 14, 18, 18, 14, 16, 14, 28, 22, 24, 36, 50, 24, 18, 42, 50, 10]);
    for (let row = 2; row <= details.rowCount; row += 1) details.getCell(row, 1).numFmt = "@";

    const review = workbook.addWorksheet("Needs Review");
    review.addRow(["vin candidate", "year", "make", "model", "dealership", "submitted website", "source page", "reason", "collected at"]);
    for (const item of snapshot.excluded) review.addRow([safeSpreadsheetText(item.vinCandidate), safeSpreadsheetText(item.year), safeSpreadsheetText(item.make), safeSpreadsheetText(item.model), safeSpreadsheetText(item.dealershipName), safeSpreadsheetText(item.submittedUrl), safeSpreadsheetText(item.sourceUrl), safeSpreadsheetText(item.reason), item.collectedAt]);
    styleSheet(review, [22, 10, 14, 22, 24, 36, 50, 48, 24]);

    const report = workbook.addWorksheet("Scrape Report");
    report.addRow(["submitted website", "dealership", "status", "method", "pages processed", "site reported count", "listings discovered", "valid Ford VINs", "excluded", "duplicates merged", "retries", "warnings", "error", "started at", "completed at"]);
    for (const site of snapshot.sites) report.addRow([safeSpreadsheetText(diagnosticUrl(site.submittedUrl)), safeSpreadsheetText(site.dealershipName), site.status, site.method ?? "", site.pagesProcessed, site.reportedInventoryCount ?? "", site.listingsDiscovered, site.validFordVins, site.excluded, site.duplicatesMerged, site.retryCount, safeSpreadsheetText(site.warnings.join(" | ")), safeSpreadsheetText(site.error), site.startedAt ?? "", site.completedAt ?? ""]);
    styleSheet(report, [38, 24, 24, 18, 14, 16, 16, 16, 12, 16, 10, 50, 50, 24, 24]);
    report.addRow([]);
    report.addRow(["Generated", new Date().toISOString()]);
    report.addRow(["Incomplete batch", snapshot.incomplete ? "Yes" : "No"]);
    report.addRow(["Application feature", "Inventory Scraper v1"]);

    await fs.rm(temp, { force: true });
    await workbook.xlsx.writeFile(temp);
    const inspection = await this.workbookReader.inspect(temp);
    const first = inspection.sheets[0];
    if (first?.name !== "Inventory" || !first.mapping || !first.fordReady || first.validVins !== vehicles.length) {
      await fs.rm(temp, { force: true });
      throw new Error("The generated workbook did not pass Recall Tester compatibility validation.");
    }
    await fs.rename(temp, outputPath);
    const sanitizedReport = {
      generatedAt: new Date().toISOString(),
      incomplete: snapshot.incomplete,
      counts: snapshot.counts,
      sites: snapshot.sites.map((site) => ({ ...site, submittedUrl: diagnosticUrl(site.submittedUrl), normalizedUrl: diagnosticUrl(site.normalizedUrl) })),
      exportedVins: vehicles.map((vehicle) => vehicle.vin),
    };
    await fs.writeFile(reportPath, JSON.stringify(sanitizedReport, null, 2), "utf8");
    return {
      outputPath,
      reportPath,
      vehiclesExported: vehicles.length,
      dealerships: new Set(vehicles.map((vehicle) => vehicle.dealershipName)).size,
      incomplete: snapshot.incomplete,
    };
  }
}
