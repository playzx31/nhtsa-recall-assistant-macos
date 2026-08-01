import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it } from "vitest";
import { ReynoldsWorkbookService } from "../../src/reynolds-lookup/main/workbook";

const directories: string[] = [];
async function temporary(): Promise<string> { const value = await fs.mkdtemp(path.join(os.tmpdir(), "reynolds-workbook-")); directories.push(value); return value; }
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))); });

async function makeWorkbook(directory: string, existing = false): Promise<string> {
  const file = path.join(directory, "customers.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Authorized Test");
  sheet.getCell("A1").value = "Synthetic dealership workflow";
  sheet.getCell("A3").value = { richText: [{ text: " Vin " }] };
  sheet.getCell("B3").value = { richText: [{ text: "PHONE" }, { text: " NUMBER" }] };
  sheet.getCell("C3").value = "Keep Me";
  sheet.getCell("A4").value = "2FMPK4G93HBC32473";
  sheet.getCell("B4").value = existing ? "5865550111" : "";
  sheet.getCell("C4").value = { formula: "1+1", result: 2 };
  sheet.getColumn(1).width = 25;
  sheet.getCell("B4").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
  await workbook.xlsx.writeFile(file);
  return file;
}

describe("Reynolds workbook protection", () => {
  it("detects rich-text headers outside row 1 and preserves the source workbook", async () => {
    const directory = await temporary();
    const source = await makeWorkbook(directory);
    const before = await fs.readFile(source);
    const service = new ReynoldsWorkbookService();
    const inspection = await service.inspect(source);
    expect(inspection.sheets[0].mapping).toEqual({ headerRow: 3, vin: 1, phoneNumber: 2 });
    const output = await service.createOutput(source, directory);
    await service.writePhoneAtomic(output.outputPath, "Authorized Test", 4, "2FMPK4G93HBC32473", "5865550123", false);
    expect(await fs.readFile(source)).toEqual(before);
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile(output.outputPath);
    const sheet = workbook.getWorksheet("Authorized Test")!;
    expect(sheet.getCell("B4").value).toBe("5865550123");
    expect(sheet.getCell("B4").fill).toEqual({ type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } });
    expect(sheet.getCell("C4").formula).toBe("1+1");
    expect(sheet.getColumn(1).width).toBe(25);
  });

  it("preserves existing phones unless overwrite is explicit", async () => {
    const directory = await temporary(); const source = await makeWorkbook(directory, true); const service = new ReynoldsWorkbookService();
    const output = await service.createOutput(source, directory);
    await expect(service.writePhoneAtomic(output.outputPath, "Authorized Test", 4, "2FMPK4G93HBC32473", "5865550123", false)).rejects.toThrow(/overwrite permission/);
    await expect(service.writePhoneAtomic(output.outputPath, "Authorized Test", 4, "2FMPK4G93HBC32473", "5865550123", true)).resolves.toBeUndefined();
  });

  it("reverifies the immutable VIN immediately before writing", async () => {
    const directory = await temporary(); const source = await makeWorkbook(directory); const service = new ReynoldsWorkbookService();
    const output = await service.createOutput(source, directory);
    await expect(service.writePhoneAtomic(output.outputPath, "Authorized Test", 4, "1FTFW1E50JFC12345", "5865550123", false)).rejects.toThrow(/locked VIN/);
  });

  it("recovers the prior output after an interrupted atomic replacement", async () => {
    const directory = await temporary(); const source = await makeWorkbook(directory); const service = new ReynoldsWorkbookService();
    const output = await service.createOutput(source, directory);
    await fs.rename(output.outputPath, `${output.outputPath}.backup`);
    await fs.writeFile(`${output.outputPath}.writing`, "partial");
    await service.recoverAtomic(output.outputPath);
    expect((await fs.stat(output.outputPath)).size).toBeGreaterThan(100);
    await expect(fs.access(`${output.outputPath}.writing`)).rejects.toThrow();
  });
});
