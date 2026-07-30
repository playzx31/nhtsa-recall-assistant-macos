import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import type { ColumnMapping, RecallResult, SheetInspection, WorkbookInspection } from "../../shared/contracts";
import { formatFordCampaigns } from "../../shared/ford";
import { joinedRecallNumbers } from "../../shared/recalls";
import { normalizeVin, validateVin } from "../../shared/vin";
import type { CompletedRow, JobRecord } from "./journal";

const REQUIRED_HEADERS: Record<"vin" | "recalls" | "advanceNotice", string[]> = {
  vin: ["vin"],
  recalls: ["recalls"],
  advanceNotice: ["advance notice", "advance notices"],
};
const OPTIONAL_HEADERS: Record<"location" | "unitNumber" | "model" | "year", string[]> = {
  location: ["location"],
  unitNumber: ["unit number", "unit #"],
  model: ["model"],
  year: ["year"],
};
const CUSTOMER_SATISFACTION_HEADERS = ["customer satisfaction", "customer satisfaction program", "customer satisfaction programs"];

function headerText(value: ExcelJS.CellValue): string {
  if (value && typeof value === "object" && "richText" in value) {
    return value.richText.map((part) => part.text).join("").trim();
  }
  return String(value ?? "").trim();
}

function normalizedHeader(value: ExcelJS.CellValue): string {
  return headerText(value).replace(/\s+/g, " ").toLowerCase();
}

function locateHeader(headers: Map<string, number>, aliases: string[]): number | undefined {
  return aliases.map((alias) => headers.get(alias)).find((value) => value !== undefined);
}

interface DetectedMapping {
  mapping: ColumnMapping | null;
  labels: Record<string, string>;
  fordReady: boolean;
  fordError?: string;
  error?: string;
}

function rowHeaders(sheet: ExcelJS.Worksheet, rowNumber: number): Map<string, number> {
  const headers = new Map<string, number>();
  sheet.getRow(rowNumber).eachCell({ includeEmpty: false }, (cell, column) => {
    const normalized = normalizedHeader(cell.value);
    if (normalized && !headers.has(normalized)) headers.set(normalized, column);
  });
  return headers;
}

function detectMapping(sheet: ExcelJS.Worksheet): DetectedMapping {
  let headerRow = 1;
  let headers = rowHeaders(sheet, headerRow);
  let bestScore = -1;
  const maximumHeaderRow = Math.min(Math.max(sheet.rowCount, 1), 25);
  for (let row = 1; row <= maximumHeaderRow; row += 1) {
    const candidate = rowHeaders(sheet, row);
    const score = [REQUIRED_HEADERS.vin, REQUIRED_HEADERS.recalls, REQUIRED_HEADERS.advanceNotice]
      .filter((aliases) => locateHeader(candidate, aliases) !== undefined).length;
    if (score > bestScore) {
      bestScore = score;
      headerRow = row;
      headers = candidate;
    }
    if (score === 3) break;
  }

  const labels: Record<string, string> = {};
  const required = {
    vin: locateHeader(headers, REQUIRED_HEADERS.vin),
    recalls: locateHeader(headers, REQUIRED_HEADERS.recalls),
    advanceNotice: locateHeader(headers, REQUIRED_HEADERS.advanceNotice),
  };
  for (const [key, aliases] of Object.entries({ ...REQUIRED_HEADERS, ...OPTIONAL_HEADERS, customerSatisfaction: CUSTOMER_SATISFACTION_HEADERS })) {
    const column = locateHeader(headers, aliases);
    if (column) labels[key] = `${sheet.getColumn(column).letter} · ${headerText(sheet.getCell(headerRow, column).value)}`;
  }
  const missing = Object.entries(required).filter(([, value]) => !value).map(([key]) => key === "advanceNotice" ? "advance notice" : key);
  if (missing.length) {
    return {
      mapping: null,
      labels,
      fordReady: false,
      fordError: "Ford mode also requires Customer Satisfaction.",
      error: `Missing required header${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`,
    };
  }

  const mapping: ColumnMapping = {
    headerRow,
    vin: required.vin!,
    recalls: required.recalls!,
    advanceNotice: required.advanceNotice!,
  };
  for (const [key, aliases] of Object.entries(OPTIONAL_HEADERS)) {
    const column = locateHeader(headers, aliases);
    if (column) mapping[key as keyof typeof OPTIONAL_HEADERS] = column;
  }
  const customerSatisfaction = locateHeader(headers, CUSTOMER_SATISFACTION_HEADERS);
  if (customerSatisfaction) mapping.customerSatisfaction = customerSatisfaction;
  return {
    mapping,
    labels,
    fordReady: customerSatisfaction !== undefined,
    fordError: customerSatisfaction === undefined ? "Missing required Ford header: Customer Satisfaction." : undefined,
  };
}

function hasValue(cell: ExcelJS.Cell): boolean {
  return cell.value !== null && cell.value !== undefined && String(cell.value).trim() !== "";
}

export class WorkbookService {
  async inspect(workbookPath: string): Promise<WorkbookInspection> {
    if (path.extname(workbookPath).toLowerCase() !== ".xlsx") throw new Error("Only .xlsx workbooks are supported.");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    const sheets: SheetInspection[] = workbook.worksheets.map((sheet) => {
      const detected = detectMapping(sheet);
      if (!detected.mapping) {
        return { name: sheet.name, mapping: null, headerLabels: detected.labels, dataRows: 0, validVins: 0, invalidVins: 0, existingRecallCells: 0, existingFordResultCells: 0, fordReady: false, fordError: detected.fordError, error: detected.error };
      }
      let dataRows = 0, validVins = 0, invalidVins = 0, existingRecallCells = 0, existingFordResultCells = 0;
      for (let row = detected.mapping.headerRow + 1; row <= sheet.rowCount; row += 1) {
        const vin = normalizeVin(sheet.getCell(row, detected.mapping.vin).value);
        if (!vin) continue;
        dataRows += 1;
        if (validateVin(vin).valid) validVins += 1; else invalidVins += 1;
        const hasRecallData = hasValue(sheet.getCell(row, detected.mapping.recalls)) || hasValue(sheet.getCell(row, detected.mapping.advanceNotice));
        if (hasRecallData) existingRecallCells += 1;
        if (hasRecallData || (detected.mapping.customerSatisfaction !== undefined && hasValue(sheet.getCell(row, detected.mapping.customerSatisfaction)))) existingFordResultCells += 1;
      }
      return { name: sheet.name, mapping: detected.mapping, headerLabels: detected.labels, dataRows, validVins, invalidVins, existingRecallCells, existingFordResultCells, fordReady: detected.fordReady, fordError: detected.fordError };
    });
    return { path: workbookPath, fileName: path.basename(workbookPath), sheets };
  }

  async createOutput(originalPath: string, outputDirectory: string): Promise<{ outputPath: string; errorReportPath: string }> {
    await this.assertReadableAndUnlocked(originalPath);
    await fs.mkdir(outputDirectory, { recursive: true });
    const parsed = path.parse(originalPath);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outputPath = path.join(outputDirectory, `${parsed.name}-recall-results-${timestamp}.xlsx`);
    const errorReportPath = path.join(outputDirectory, `${parsed.name}-recall-errors-${timestamp}.csv`);
    await fs.copyFile(originalPath, outputPath, fs.constants.COPYFILE_EXCL);
    return { outputPath, errorReportPath };
  }

  async records(workbookPath: string, sheetName: string): Promise<JobRecord[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) throw new Error(`Worksheet “${sheetName}” no longer exists.`);
    const { mapping, error } = detectMapping(sheet);
    if (!mapping) throw new Error(error);
    const records: JobRecord[] = [];
    for (let row = mapping.headerRow + 1; row <= sheet.rowCount; row += 1) {
      const rawVin = headerText(sheet.getCell(row, mapping.vin).value);
      const vin = normalizeVin(rawVin);
      if (vin) records.push(Object.freeze({ row, vin, rawVin }));
    }
    return records;
  }

  async writeVerifiedResults(
    outputPath: string,
    sheetName: string,
    completed: CompletedRow[],
    overwriteExisting: boolean,
  ): Promise<void> {
    await this.recoverAtomic(outputPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputPath);
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) throw new Error(`Worksheet “${sheetName}” is missing from the output copy.`);
    const { mapping, error } = detectMapping(sheet);
    if (!mapping) throw new Error(error);
    for (const item of completed) {
      const expectedVin = normalizeVin(sheet.getCell(item.row, mapping.vin).value);
      if (expectedVin !== item.vin) throw new Error(`Workbook row ${item.row} no longer contains the expected VIN. Save paused.`);
      const recallsCell = sheet.getCell(item.row, mapping.recalls);
      const advanceCell = sheet.getCell(item.row, mapping.advanceNotice);
      const fordResult = item.result.source === "ford";
      if (fordResult && mapping.customerSatisfaction === undefined) throw new Error("The Customer Satisfaction column is missing from the output copy.");
      const customerCell = fordResult ? sheet.getCell(item.row, mapping.customerSatisfaction!) : null;
      const expectedRecalls = fordResult ? formatFordCampaigns(item.result.openRecalls) : joinedRecallNumbers(item.result.openRecalls);
      const expectedAdvance = fordResult ? formatFordCampaigns(item.result.advanceNotices) : joinedRecallNumbers(item.result.advanceNotices);
      const expectedCustomer = fordResult ? formatFordCampaigns(item.result.customerSatisfaction ?? []) : "";
      const alreadyMatchesVerifiedResult = headerText(recallsCell.value) === expectedRecalls
        && headerText(advanceCell.value) === expectedAdvance
        && (!customerCell || headerText(customerCell.value) === expectedCustomer);
      if (!overwriteExisting && (hasValue(recallsCell) || hasValue(advanceCell) || Boolean(customerCell && hasValue(customerCell))) && !alreadyMatchesVerifiedResult) {
        throw new Error(`Row ${item.row} contains existing recall data and overwrite permission was not granted.`);
      }
      this.assignPreservingStyle(recallsCell, expectedRecalls);
      this.assignPreservingStyle(advanceCell, expectedAdvance);
      if (customerCell) this.assignPreservingStyle(customerCell, expectedCustomer);
    }
    const temp = `${outputPath}.writing`;
    const backup = `${outputPath}.backup`;
    await fs.rm(temp, { force: true });
    await workbook.xlsx.writeFile(temp);
    const tempStats = await fs.stat(temp);
    if (tempStats.size < 100) throw new Error("The temporary workbook save was unexpectedly empty.");
    await fs.rm(backup, { force: true });
    await fs.rename(outputPath, backup);
    try {
      await fs.rename(temp, outputPath);
      await fs.rm(backup, { force: true });
    } catch (error) {
      await fs.rename(backup, outputPath).catch(() => undefined);
      throw error;
    }
  }

  async recoverAtomic(outputPath: string): Promise<void> {
    const backup = `${outputPath}.backup`;
    const writing = `${outputPath}.writing`;
    const outputExists = await fs.access(outputPath).then(() => true).catch(() => false);
    const backupExists = await fs.access(backup).then(() => true).catch(() => false);
    if (!outputExists && backupExists) await fs.rename(backup, outputPath);
    else if (outputExists && backupExists) await fs.rm(backup, { force: true });
    await fs.rm(writing, { force: true });
  }

  private assignPreservingStyle(cell: ExcelJS.Cell, value: string): void {
    const style = cell.style;
    const numFmt = cell.numFmt;
    cell.value = value;
    cell.style = style;
    cell.numFmt = numFmt;
  }

  private async assertReadableAndUnlocked(workbookPath: string): Promise<void> {
    try {
      const handle = await fs.open(workbookPath, "r+");
      await handle.close();
    } catch {
      throw new Error("The workbook is unavailable or locked. Close it in Excel, then select it again.");
    }
  }
}

export function resultForCells(vin: string, openRecalls: string, advanceNotices: string): RecallResult {
  return {
    vin,
    openRecalls: openRecalls ? openRecalls.split("; ") : [],
    advanceNotices: advanceNotices ? advanceNotices.split("; ") : [],
    customerSatisfaction: [],
    source: "nhtsa",
    clear: !openRecalls && !advanceNotices,
  };
}
