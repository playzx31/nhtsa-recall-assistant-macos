import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { normalizeVin, validateVin } from "../../shared/vin";
import type { ReynoldsColumnMapping, ReynoldsCompletedRow, ReynoldsRowError, ReynoldsSheetInspection, ReynoldsWorkbookInspection } from "../shared/contracts";

const VIN_HEADERS = ["vin"];
const PHONE_HEADERS = ["phone number"];

export interface ReynoldsJobRecord {
  readonly row: number;
  readonly rawVin: string;
  readonly vin: string;
  readonly valid: boolean;
  readonly invalidReason?: string;
  readonly existingPhone: boolean;
}

function cellText(value: ExcelJS.CellValue): string {
  if (value && typeof value === "object" && "richText" in value) return value.richText.map((part) => part.text).join("").trim();
  if (value && typeof value === "object" && "text" in value && typeof value.text === "string") return value.text.trim();
  return String(value ?? "").trim();
}

function normalizedHeader(value: ExcelJS.CellValue): string {
  return cellText(value).replace(/\s+/g, " ").toLowerCase();
}

function hasValue(cell: ExcelJS.Cell): boolean {
  return cell.value !== null && cell.value !== undefined && cellText(cell.value) !== "";
}

function rowHeaders(sheet: ExcelJS.Worksheet, rowNumber: number): Map<string, number> {
  const result = new Map<string, number>();
  sheet.getRow(rowNumber).eachCell({ includeEmpty: false }, (cell, column) => {
    const key = normalizedHeader(cell.value);
    if (key && !result.has(key)) result.set(key, column);
  });
  return result;
}

function aliasColumn(headers: Map<string, number>, aliases: string[]): number | undefined {
  for (const alias of aliases) {
    const found = headers.get(alias);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function detectReynoldsMapping(sheet: ExcelJS.Worksheet): { mapping: ReynoldsColumnMapping | null; labels: ReynoldsSheetInspection["headerLabels"]; error?: string } {
  let best: { row: number; headers: Map<string, number>; score: number } | undefined;
  const maximum = Math.min(Math.max(sheet.rowCount, 1), 25);
  for (let row = 1; row <= maximum; row += 1) {
    const headers = rowHeaders(sheet, row);
    const score = Number(aliasColumn(headers, VIN_HEADERS) !== undefined) + Number(aliasColumn(headers, PHONE_HEADERS) !== undefined);
    if (!best || score > best.score) best = { row, headers, score };
    if (score === 2) break;
  }
  const headerRow = best?.row ?? 1;
  const headers = best?.headers ?? new Map<string, number>();
  const vin = aliasColumn(headers, VIN_HEADERS);
  const phoneNumber = aliasColumn(headers, PHONE_HEADERS);
  const labels: ReynoldsSheetInspection["headerLabels"] = {};
  if (vin !== undefined) labels.vin = `${sheet.getColumn(vin).letter} · ${cellText(sheet.getCell(headerRow, vin).value)}`;
  if (phoneNumber !== undefined) labels.phoneNumber = `${sheet.getColumn(phoneNumber).letter} · ${cellText(sheet.getCell(headerRow, phoneNumber).value)}`;
  const missing = [vin === undefined ? "VIN" : "", phoneNumber === undefined ? "PHONE NUMBER" : ""].filter(Boolean);
  if (missing.length) return { mapping: null, labels, error: `Missing required header${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.` };
  return { mapping: { headerRow, vin: vin!, phoneNumber: phoneNumber! }, labels };
}

export class ReynoldsWorkbookService {
  async inspect(workbookPath: string): Promise<ReynoldsWorkbookInspection> {
    if (path.extname(workbookPath).toLowerCase() !== ".xlsx") throw new Error("Only .xlsx workbooks are supported for Reynolds Phone Lookup.");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    const sheets = workbook.worksheets.map((sheet): ReynoldsSheetInspection => {
      const detected = detectReynoldsMapping(sheet);
      if (!detected.mapping) return { name: sheet.name, mapping: null, headerLabels: detected.labels, totalRows: 0, eligibleRows: 0, blankVins: 0, invalidVins: 0, existingPhones: 0, error: detected.error };
      let totalRows = 0, eligibleRows = 0, blankVins = 0, invalidVins = 0, existingPhones = 0;
      for (let row = detected.mapping.headerRow + 1; row <= sheet.rowCount; row += 1) {
        const rawVin = cellText(sheet.getCell(row, detected.mapping.vin).value);
        const phone = sheet.getCell(row, detected.mapping.phoneNumber);
        if (!rawVin) {
          if (sheet.getRow(row).actualCellCount > 0) blankVins += 1;
          continue;
        }
        totalRows += 1;
        const checked = validateVin(normalizeVin(rawVin));
        if (!checked.valid) invalidVins += 1;
        else if (hasValue(phone)) existingPhones += 1;
        else eligibleRows += 1;
      }
      return { name: sheet.name, mapping: detected.mapping, headerLabels: detected.labels, totalRows, eligibleRows, blankVins, invalidVins, existingPhones };
    });
    return { path: workbookPath, fileName: path.basename(workbookPath), sheets };
  }

  async records(workbookPath: string, sheetName: string): Promise<ReynoldsJobRecord[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(workbookPath);
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) throw new Error(`Worksheet “${sheetName}” no longer exists.`);
    const detected = detectReynoldsMapping(sheet);
    if (!detected.mapping) throw new Error(detected.error);
    const records: ReynoldsJobRecord[] = [];
    for (let row = detected.mapping.headerRow + 1; row <= sheet.rowCount; row += 1) {
      const rawVin = cellText(sheet.getCell(row, detected.mapping.vin).value);
      if (!rawVin) continue;
      const vin = normalizeVin(rawVin);
      const checked = validateVin(vin);
      records.push(Object.freeze({
        row,
        rawVin,
        vin,
        valid: checked.valid,
        invalidReason: checked.valid ? undefined : checked.reason,
        existingPhone: hasValue(sheet.getCell(row, detected.mapping.phoneNumber)),
      }));
    }
    return records;
  }

  async createOutput(originalPath: string, outputDirectory: string): Promise<{ outputPath: string; auditReportPath: string }> {
    await this.assertReadableAndUnlocked(originalPath);
    await fs.mkdir(outputDirectory, { recursive: true });
    const parsed = path.parse(originalPath);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outputPath = path.join(outputDirectory, `${parsed.name}-phone-results-${stamp}.xlsx`);
    const auditReportPath = path.join(outputDirectory, `${parsed.name}-phone-audit-${stamp}.csv`);
    await fs.copyFile(originalPath, outputPath, fs.constants.COPYFILE_EXCL);
    await fs.writeFile(auditReportPath, "Excel Row,Masked VIN,Status,Phone Found,Search Trigger Count,OCR Confidence,Retry Reason,Timestamp,Error Category\r\n", "utf8");
    return { outputPath, auditReportPath };
  }

  async verifyLockedRow(outputPath: string, sheetName: string, row: number, expectedVin: string): Promise<{ existingPhone: string }> {
    await this.recoverAtomic(outputPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputPath);
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) throw new Error(`Worksheet “${sheetName}” is missing from the output copy.`);
    const detected = detectReynoldsMapping(sheet);
    if (!detected.mapping) throw new Error(detected.error);
    const actualVin = normalizeVin(cellText(sheet.getCell(row, detected.mapping.vin).value));
    if (actualVin !== expectedVin) throw new Error(`Workbook row ${row} contains ${actualVin || "a blank VIN"}, not the locked VIN ${expectedVin}.`);
    return { existingPhone: cellText(sheet.getCell(row, detected.mapping.phoneNumber).value) };
  }

  async writePhoneAtomic(outputPath: string, sheetName: string, row: number, expectedVin: string, phone: string, overwriteExisting: boolean): Promise<void> {
    if (!/^\d{10}$/.test(phone)) throw new Error("The detected phone number did not pass the ten-digit text validation rule.");
    await this.recoverAtomic(outputPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(outputPath);
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) throw new Error(`Worksheet “${sheetName}” is missing from the output copy.`);
    const detected = detectReynoldsMapping(sheet);
    if (!detected.mapping) throw new Error(detected.error);
    const actualVin = normalizeVin(cellText(sheet.getCell(row, detected.mapping.vin).value));
    if (actualVin !== expectedVin) throw new Error(`Workbook row ${row} no longer contains the locked VIN. Nothing was written.`);
    const destination = sheet.getCell(row, detected.mapping.phoneNumber);
    if (hasValue(destination) && cellText(destination.value) !== phone && !overwriteExisting) throw new Error(`Row ${row} already contains a phone number and overwrite permission was not granted.`);
    const style = destination.style;
    const numberFormat = destination.numFmt;
    destination.value = phone;
    destination.style = style;
    destination.numFmt = numberFormat;
    await this.atomicReplace(workbook, outputPath);
  }

  async writeAudit(auditPath: string, completed: ReynoldsCompletedRow[], errors: ReynoldsRowError[]): Promise<void> {
    const quote = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const rows = ["Excel Row,Masked VIN,Status,Phone Found,Search Trigger Count,OCR Confidence,Retry Reason,Timestamp,Error Category"];
    for (const item of completed) rows.push([item.row, this.maskVin(item.vin), item.status, item.phoneFound ? "Yes" : "No", item.searchTriggerCount, item.ocrConfidence ?? "", "", item.completedAt, ""].map(quote).join(","));
    for (const item of errors) rows.push([item.row, item.maskedVin, item.status, "No", item.searchTriggerCount, "", item.reason, item.timestamp, item.status].map(quote).join(","));
    const temp = `${auditPath}.tmp`;
    await fs.writeFile(temp, `${rows.join("\r\n")}\r\n`, "utf8");
    await fs.rename(temp, auditPath).catch(async () => { await fs.rm(auditPath, { force: true }); await fs.rename(temp, auditPath); });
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

  private async atomicReplace(workbook: ExcelJS.Workbook, outputPath: string): Promise<void> {
    const temp = `${outputPath}.writing`;
    const backup = `${outputPath}.backup`;
    await fs.rm(temp, { force: true });
    await workbook.xlsx.writeFile(temp);
    if ((await fs.stat(temp)).size < 100) throw new Error("The temporary Reynolds workbook save was unexpectedly empty.");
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

  private async assertReadableAndUnlocked(workbookPath: string): Promise<void> {
    try {
      const handle = await fs.open(workbookPath, "r+");
      await handle.close();
    } catch {
      throw new Error("The workbook is unavailable or locked. Close it in Excel, then select it again.");
    }
  }

  private maskVin(vin: string): string { return `${vin.slice(0, 4)}*********${vin.slice(-4)}`; }
}
