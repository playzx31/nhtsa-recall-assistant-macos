import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { validateWebsiteInputs } from "../shared/url-policy";
import type { WebsiteValidationResult } from "../shared/contracts";

const MAX_IMPORT_BYTES = 25_000_000;

function cellText(value: ExcelJS.CellValue): string {
  if (value && typeof value === "object") {
    if ("richText" in value) return value.richText.map((part) => part.text).join("").trim();
    if ("formula" in value) return typeof value.result === "string" ? value.result.trim() : "";
  }
  return String(value ?? "").trim();
}

export function parseSimpleCsv(value: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quoted) {
      if (character === '"' && value[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"' && !field) quoted = true;
    else if (character === ",") { row.push(field); field = ""; }
    else if (character === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += character;
  }
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  return rows;
}

function likelyWebsiteValues(rows: string[][]): string[] {
  return rows.flat().map((value) => value.trim()).filter((value) => /^(?:https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(value)).slice(0, 250);
}

export class InventoryUrlImportService {
  async import(filePath: string): Promise<WebsiteValidationResult> {
    const stats = await fs.stat(filePath);
    if (stats.size > MAX_IMPORT_BYTES) throw new Error("The website-list file is too large. Use a file smaller than 25 MB.");
    const extension = path.extname(filePath).toLowerCase();
    let values: string[];
    if (extension === ".txt") values = (await fs.readFile(filePath, "utf8")).split(/\r?\n/);
    else if (extension === ".csv") values = likelyWebsiteValues(parseSimpleCsv(await fs.readFile(filePath, "utf8")));
    else if (extension === ".xlsx") {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(filePath);
      const cells: string[][] = [];
      for (const sheet of workbook.worksheets.slice(0, 10)) {
        for (let row = 1; row <= Math.min(sheet.rowCount, 10_000); row += 1) {
          const valuesInRow: string[] = [];
          sheet.getRow(row).eachCell({ includeEmpty: false }, (cell) => valuesInRow.push(cellText(cell.value)));
          cells.push(valuesInRow);
        }
      }
      values = likelyWebsiteValues(cells);
    } else throw new Error("Website lists must be .txt, .csv, or .xlsx files.");
    return validateWebsiteInputs(values);
  }
}
