import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { NhtsaBrowserAdapter } from "../src/main/services/browser";
import { WorkbookService } from "../src/main/services/workbook";

const root = "C:\\Users\\Kenne\\Documents\\Codex\\2026-07-29\\i-have-enough-information-to-write\\work\\service-live-smoke";
const vin = "2FMPK4G93HBC32473";

async function main() {
  await fs.mkdir(root, { recursive: true });
  const inputPath = path.join(root, "one-vin-input.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Inventory");
  sheet.columns = [
    { header: "location", key: "location", width: 18 },
    { header: "vin", key: "vin", width: 24 },
    { header: "unit number", key: "unit", width: 16 },
    { header: "model", key: "model", width: 18 },
    { header: "year", key: "year", width: 10 },
    { header: "recalls", key: "recalls", width: 18 },
    { header: "advance notice", key: "advance", width: 20 },
  ];
  sheet.addRow({ location: "Smoke Test", vin, unit: "TEST-1", model: "Edge", year: 2017 });
  sheet.getRow(1).font = { bold: true };
  await workbook.xlsx.writeFile(inputPath);

  const workbookService = new WorkbookService();
  const inspection = await workbookService.inspect(inputPath);
  const { outputPath } = await workbookService.createOutput(inputPath, root);
  const adapter = new NhtsaBrowserAdapter(path.join(root, "browser-profile"), path.join(root, "diagnostics"));
  const states: string[] = [];
  try {
    const result = await adapter.lookup(vin, { state: (state) => states.push(state) });
    await workbookService.writeVerifiedResults(outputPath, "Inventory", [{ row: 2, vin, result, completedAt: new Date().toISOString() }], false);
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.readFile(outputPath);
    const savedSheet = saved.getWorksheet("Inventory")!;
    const evidence = {
      ok: true,
      capturedAt: new Date().toISOString(),
      inspection: inspection.sheets[0],
      states,
      result,
      savedCells: { recalls: savedSheet.getCell("F2").value, advanceNotice: savedSheet.getCell("G2").value },
      originalCells: { recalls: sheet.getCell("F2").value, advanceNotice: sheet.getCell("G2").value },
      outputPath,
    };
    if (evidence.savedCells.recalls !== null || evidence.savedCells.advanceNotice !== "25S87") throw new Error(`Unexpected saved cells: ${JSON.stringify(evidence.savedCells)}`);
    await fs.writeFile(path.join(root, "result.json"), JSON.stringify(evidence, null, 2));
  } finally {
    await adapter.disconnect();
  }
}

main().catch(async (error) => {
  await fs.writeFile(path.join(root, "result.json"), JSON.stringify({ ok: false, capturedAt: new Date().toISOString(), error: error instanceof Error ? error.stack : String(error) }, null, 2));
  process.exitCode = 1;
});
