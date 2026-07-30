import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it } from "vitest";
import { WorkbookService } from "../src/main/services/workbook";

const tempDirectories: string[] = [];
async function tempDir(): Promise<string> { const value = await fs.mkdtemp(path.join(os.tmpdir(), "nhtsa-workbook-")); tempDirectories.push(value); return value; }
afterEach(async () => { await Promise.all(tempDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))); });

async function makeWorkbook(directory: string, existing = false): Promise<string> {
  const file = path.join(directory, "inventory.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Inventory");
  sheet.columns = [
    { header: " location ", key: "location", width: 22 },
    { header: "VIN", key: "vin", width: 24 },
    { header: "unit number", key: "unit", width: 16 },
    { header: "model", key: "model", width: 20 },
    { header: "year", key: "year", width: 12 },
    { header: " recalls ", key: "recalls", width: 18 },
    { header: "ADVANCE NOTICE", key: "advance", width: 21 },
  ];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF25314D" } };
  sheet.addRow({ location: "North", vin: "2FMPK4G93HBC32473", unit: "U-12", model: "Edge", recalls: existing ? "OLD1" : "", advance: "" });
  sheet.addRow({ location: "North", vin: "2FMPK4G95HBC32474", unit: "U-13", model: "Edge", recalls: "", advance: "" });
  sheet.getCell("E2").value = { formula: "2020+1", result: 2021 };
  sheet.getCell("F2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
  await workbook.xlsx.writeFile(file);
  return file;
}

describe("workbook safety", () => {
  it("detects trimmed case-insensitive headers and preserves formatting, formulas, widths, and A–E values", async () => {
    const directory = await tempDir();
    const original = await makeWorkbook(directory);
    const service = new WorkbookService();
    const inspection = await service.inspect(original);
    expect(inspection.sheets[0].mapping).toMatchObject({ vin: 2, recalls: 6, advanceNotice: 7 });
    const before = new ExcelJS.Workbook(); await before.xlsx.readFile(original);
    const { outputPath } = await service.createOutput(original, directory);
    await service.writeVerifiedResults(outputPath, "Inventory", [{
      row: 2, vin: "2FMPK4G93HBC32473", completedAt: new Date().toISOString(),
      result: { vin: "2FMPK4G93HBC32473", openRecalls: ["24S55", "24S12"], advanceNotices: ["25S87"], clear: false },
    }], false);
    const after = new ExcelJS.Workbook(); await after.xlsx.readFile(outputPath);
    const beforeSheet = before.getWorksheet("Inventory")!;
    const afterSheet = after.getWorksheet("Inventory")!;
    for (let column = 1; column <= 5; column += 1) expect(afterSheet.getCell(2, column).value).toEqual(beforeSheet.getCell(2, column).value);
    expect(afterSheet.getCell("E2").formula).toBe("2020+1");
    expect(afterSheet.getColumn(1).width).toBe(22);
    expect(afterSheet.getCell("F2").fill).toEqual(beforeSheet.getCell("F2").fill);
    expect(afterSheet.getCell("F2").value).toBe("24S55; 24S12");
    expect(afterSheet.getCell("G2").value).toBe("25S87");
    expect((await fs.stat(original)).size).toBeGreaterThan(0);
  });

  it("refuses preexisting nonblank recall cells without explicit permission", async () => {
    const directory = await tempDir();
    const original = await makeWorkbook(directory, true);
    const service = new WorkbookService();
    const { outputPath } = await service.createOutput(original, directory);
    await expect(service.writeVerifiedResults(outputPath, "Inventory", [{ row: 2, vin: "2FMPK4G93HBC32473", completedAt: new Date().toISOString(), result: { vin: "2FMPK4G93HBC32473", openRecalls: ["NEW1"], advanceNotices: [], clear: false } }], false)).rejects.toThrow(/overwrite permission/);
  });

  it("accepts its own prior verified cells while saving the next spreadsheet row", async () => {
    const directory = await tempDir();
    const original = await makeWorkbook(directory);
    const service = new WorkbookService();
    const { outputPath } = await service.createOutput(original, directory);
    const first = {
      row: 2, vin: "2FMPK4G93HBC32473", completedAt: new Date().toISOString(),
      result: { vin: "2FMPK4G93HBC32473", openRecalls: [], advanceNotices: ["25S87"], clear: false },
    };
    const second = {
      row: 3, vin: "2FMPK4G95HBC32474", completedAt: new Date().toISOString(),
      result: { vin: "2FMPK4G95HBC32474", openRecalls: ["24S55"], advanceNotices: [], clear: false },
    };
    await service.writeVerifiedResults(outputPath, "Inventory", [first], false);
    await service.writeVerifiedResults(outputPath, "Inventory", [first, second], false);
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.readFile(outputPath);
    const sheet = saved.getWorksheet("Inventory")!;
    expect(sheet.getCell("F2").value).toBe("");
    expect(sheet.getCell("G2").value).toBe("25S87");
    expect(sheet.getCell("F3").value).toBe("24S55");
    expect(sheet.getCell("G3").value).toBe("");
  });

  it("recovers the prior atomic copy after an interrupted replacement", async () => {
    const directory = await tempDir();
    const output = path.join(directory, "output.xlsx");
    await fs.writeFile(`${output}.backup`, "recover-me");
    await fs.writeFile(`${output}.writing`, "partial");
    const service = new WorkbookService();
    await service.recoverAtomic(output);
    expect(await fs.readFile(output, "utf8")).toBe("recover-me");
    await expect(fs.access(`${output}.writing`)).rejects.toThrow();
  });
});
