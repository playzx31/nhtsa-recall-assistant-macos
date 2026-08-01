import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root: projectRoot, appType: "custom", logLevel: "error", server: { middlewareMode: true } });

try {
  const { InventoryWorkbookExporter } = await server.ssrLoadModule("/src/inventory-scraper/main/exporter.ts");
  const { validateVehicleCandidate } = await server.ssrLoadModule("/src/inventory-scraper/shared/vehicle.ts");
  const timestamp = new Date().toISOString();
  const dealership = "Fixture Ford";
  const submittedUrl = "https://fixture-ford.example/inventory";
  const candidates = [
    { vin: "2FMPK4G93HBC32473", year: 2017, make: "Ford", model: "Edge", trim: "SEL", stockNumber: "SAMPLE-001", condition: "used", dealershipName: dealership, submittedUrl, sourceUrl: `${submittedUrl}/edge-sel`, method: "json-ld" },
    { vin: "1FMSK8BH1LGC98182", year: 2020, make: "Ford Motor Company", model: "Explorer", trim: "XLT", stockNumber: "SAMPLE-002", condition: "used", dealershipName: dealership, submittedUrl, sourceUrl: `${submittedUrl}/explorer-xlt`, method: "public-json" },
  ];
  const vehicles = candidates.map((candidate) => validateVehicleCandidate(candidate).vehicle).filter(Boolean);
  const snapshot = {
    id: "sanitized-fixture-batch",
    status: "completed",
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
    sites: [{ id: "fixture-site", submittedUrl, normalizedUrl: submittedUrl, dealershipName: dealership, status: "complete", method: "json-ld", pagesProcessed: 3, reportedInventoryCount: 2, listingsDiscovered: 2, validFordVins: 2, excluded: 0, duplicatesMerged: 0, retryCount: 0, warnings: [], startedAt: timestamp, completedAt: timestamp }],
    vehicles,
    excluded: [],
    counts: { websitesTotal: 1, websitesCompleted: 1, websitesWarning: 0, websitesFailed: 0, fordVehicles: vehicles.length, validVins: vehicles.length, duplicatesMerged: 0, excluded: 0 },
    logs: [],
    incomplete: false,
    canResume: false,
  };
  const outputDirectory = path.join(projectRoot, "artifacts", "inventory-scraper-sample");
  const result = await new InventoryWorkbookExporter().export(snapshot, outputDirectory, "Inventory-Scraper-Sanitized-Sample.xlsx");
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally {
  await server.close();
}
