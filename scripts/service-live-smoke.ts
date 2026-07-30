import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { NhtsaBrowserAdapter } from "../src/main/services/browser";
import { WorkbookService } from "../src/main/services/workbook";

const root = path.resolve(process.cwd(), "..", "service-live-smoke-v110");
const vins = ["2FMPK4G93HBC32473", "2FMPK4G95HBC32474"];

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
  vins.forEach((vin, index) => sheet.addRow({ location: "Smoke Test", vin, unit: `TEST-${index + 1}`, model: "Edge", year: 2017 }));
  sheet.getRow(1).font = { bold: true };
  await workbook.xlsx.writeFile(inputPath);

  const workbookService = new WorkbookService();
  const inspection = await workbookService.inspect(inputPath);
  const { outputPath } = await workbookService.createOutput(inputPath, root);
  // The Codex execution sandbox cannot nest Chromium's OS sandbox. The packaged
  // application keeps the browser sandbox enabled when launched normally.
  const adapter = new NhtsaBrowserAdapter(path.join(root, "browser-profile"), path.join(root, "diagnostics"), false);
  const states: string[] = [];
  try {
    const results = [];
    const completed = [];
    for (let index = 0; index < vins.length; index += 1) {
      const vin = vins[index];
      const result = await adapter.lookup(vin, { state: (state) => { states.push(`${vin}: ${state}`); console.log(`${vin}: ${state}`); } });
      console.log(`Extracted ${JSON.stringify(result)}`);
      results.push(result);
      completed.push({ row: index + 2, vin, result, completedAt: new Date().toISOString() });
      await workbookService.writeVerifiedResults(outputPath, "Inventory", completed, false);
      console.log(`Workbook row ${index + 2} saved`);
      if (index < vins.length - 1) await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
    console.log("Workbook saved sequentially");
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.readFile(outputPath);
    const savedSheet = saved.getWorksheet("Inventory")!;
    const evidence = {
      ok: true,
      capturedAt: new Date().toISOString(),
      inspection: inspection.sheets[0],
      states,
      results,
      savedRows: vins.map((vin, index) => ({
        row: index + 2,
        vin,
        recalls: savedSheet.getCell(`F${index + 2}`).value,
        advanceNotice: savedSheet.getCell(`G${index + 2}`).value,
      })),
      originalRows: vins.map((vin, index) => ({
        row: index + 2,
        vin,
        recalls: sheet.getCell(`F${index + 2}`).value,
        advanceNotice: sheet.getCell(`G${index + 2}`).value,
      })),
      outputPath,
    };
    if (!results[0].advanceNotices.includes("25S87")) throw new Error(`Expected first VIN to include live advance notice 25S87: ${JSON.stringify(results[0])}`);
    for (let index = 0; index < results.length; index += 1) {
      const expectedOpen = results[index].openRecalls.join("; ");
      const expectedAdvance = results[index].advanceNotices.join("; ");
      if ((evidence.savedRows[index].recalls ?? "") !== expectedOpen || (evidence.savedRows[index].advanceNotice ?? "") !== expectedAdvance) {
        throw new Error(`Unexpected saved row ${index + 2}: ${JSON.stringify(evidence.savedRows[index])}`);
      }
      if ((evidence.originalRows[index].recalls ?? "") !== "" || (evidence.originalRows[index].advanceNotice ?? "") !== "") {
        throw new Error(`Original workbook changed at row ${index + 2}.`);
      }
    }
    await fs.writeFile(path.join(root, "result.json"), JSON.stringify(evidence, null, 2));
  } finally {
    await adapter.disconnect();
  }
}

main().catch(async (error) => {
  await fs.writeFile(path.join(root, "result.json"), JSON.stringify({ ok: false, capturedAt: new Date().toISOString(), error: error instanceof Error ? error.stack : String(error) }, null, 2));
  process.exitCode = 1;
});
