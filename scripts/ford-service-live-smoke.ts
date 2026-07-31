import { promises as fs } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { FordBrowserAdapter } from "../src/main/services/ford-browser";
import { WorkbookService } from "../src/main/services/workbook";

const root = path.resolve(process.cwd(), "..", "ford-service-live-smoke-v116");
const allVins = [
  "1FTFX1EF7HKE23408",
  "2FMPK4G93HBC32473",
  "1FTFW1E5XPKG15429",
  "2FMPK4G95HBC32474",
  "1FADP3E22EL399966",
];
const requestedLimit = Number(process.env.FORD_SMOKE_LIMIT ?? allVins.length);
const vins = allVins.slice(0, Math.min(allVins.length, Math.max(1, Number.isFinite(requestedLimit) ? requestedLimit : allVins.length)));

async function main() {
  await fs.mkdir(root, { recursive: true });
  const inputPath = path.join(root, "ford-sequential-vin-input.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Inventory");
  sheet.columns = [
    { header: "location", key: "location", width: 18 },
    { header: "vin", key: "vin", width: 24 },
    { header: "unit number", key: "unit", width: 16 },
    { header: "model", key: "model", width: 18 },
    { header: "year", key: "year", width: 10 },
    { header: "recalls", key: "recalls", width: 22 },
    { header: "advance notice", key: "advance", width: 22 },
    { header: "customer satisfaction", key: "customer", width: 42 },
  ];
  vins.forEach((vin, index) => sheet.addRow({ location: "Smoke Test", vin, unit: `FORD-${index + 1}` }));
  sheet.getRow(1).font = { bold: true };
  await workbook.xlsx.writeFile(inputPath);

  const workbookService = new WorkbookService();
  const inspection = await workbookService.inspect(inputPath);
  const { outputPath } = await workbookService.createOutput(inputPath, root);
  const profilePath = path.join(root, "chrome-profile");
  const adapter = new FordBrowserAdapter(profilePath, path.join(root, "diagnostics"));
  const states: string[] = [];
  const logs: string[] = [];
  try {
    const results = [];
    const completed = [];
    for (let index = 0; index < vins.length; index += 1) {
      const vin = vins[index];
      console.log(`Starting ${vin}`);
      const result = await adapter.lookup(vin, {
        state: (state) => { states.push(`${vin}: ${state}`); console.log(`${vin}: ${state}`); },
        log: (message) => { logs.push(`${vin}: ${message}`); console.log(`${vin}: ${message}`); },
      });
      console.log(`Extracted ${JSON.stringify(result)}`);
      results.push(result);
      completed.push({ row: index + 2, vin, result, completedAt: new Date().toISOString() });
      await workbookService.writeVerifiedResults(outputPath, "Inventory", completed, false);
      console.log(`Saved row ${index + 2}`);
      if (index < vins.length - 1) await new Promise((resolve) => setTimeout(resolve, 15_000));
    }

    const saved = new ExcelJS.Workbook();
    await saved.xlsx.readFile(outputPath);
    const savedSheet = saved.getWorksheet("Inventory")!;
    const evidence = {
      ok: true,
      capturedAt: new Date().toISOString(),
      inspection: inspection.sheets[0],
      states,
      logs,
      results,
      profileReopened: false,
      savedRows: vins.map((vin, index) => ({
        row: index + 2,
        vin,
        recalls: savedSheet.getCell(`F${index + 2}`).value,
        advanceNotice: savedSheet.getCell(`G${index + 2}`).value,
        customerSatisfaction: savedSheet.getCell(`H${index + 2}`).value,
      })),
      outputPath,
    };
    if (!results[0].openRecalls.includes("26S28")) throw new Error(`Expected Ford safety campaign 26S28: ${JSON.stringify(results[0])}`);
    if (!results[0].customerSatisfaction?.includes("26N04")) throw new Error(`Expected selected CSP campaign 26N04: ${JSON.stringify(results[0])}`);
    if (results[0].openRecalls.includes("26N04")) throw new Error("Remedy-text code 26N04 leaked into Recalls.");
    if (results[1] && (!results[1].advanceNotices.includes("25S87") || results[1].openRecalls.includes("25S87"))) throw new Error(`Expected 25S87 only in Advance Notice: ${JSON.stringify(results[1])}`);
    if (logs.some((message) => message.includes(`Search submitted for VIN ${vins[0]}. Refreshing Ford now`))) {
      throw new Error("The first VIN incorrectly used the subsequent-VIN refresh workflow.");
    }
    for (const vin of vins.slice(1)) {
      const entered = logs.findIndex((message) => message.includes(`Ford VIN input verified: ${vin}`));
      const searched = logs.findIndex((message) => message.includes(`Ford Search submitted for VIN ${vin}`));
      const refreshed = logs.findIndex((message) => message.includes(`Search submitted for VIN ${vin}. Refreshing Ford now`));
      const verified = logs.findIndex((message) => message.includes(`Ford VIN verified after refresh: ${vin}`));
      if (!(entered >= 0 && searched > entered && refreshed > searched && verified > refreshed)) {
        throw new Error(`${vin} did not follow input -> Search -> refresh -> verify in order.`);
      }
    }
    if (logs.filter((message) => message.includes("Ford post-Search refresh completed for VIN")).length < vins.length - 1) {
      throw new Error("Ford post-Search refresh was not completed for every subsequent VIN.");
    }
    await adapter.disconnect();
    const reopened = new FordBrowserAdapter(profilePath, path.join(root, "diagnostics"));
    try {
      await reopened.launch();
      evidence.profileReopened = true;
    } finally {
      await reopened.disconnect();
    }
    await fs.writeFile(path.join(root, "result.json"), JSON.stringify(evidence, null, 2));
  } catch (error) {
    await adapter.screenshot(path.join(root, "failure.png")).catch(() => undefined);
    throw error;
  } finally {
    await adapter.disconnect();
  }
}

main().catch(async (error) => {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, "result.json"), JSON.stringify({ ok: false, capturedAt: new Date().toISOString(), error: error instanceof Error ? error.stack : String(error) }, null, 2));
  process.exitCode = 1;
});
