import type { RendererApi } from "../../src/shared/contracts";
import type { InventoryInitialState, InventoryRendererApi } from "../../src/inventory-scraper/shared/contracts";

const timestamp = "2026-07-31T19:00:00.000Z";
const initial: InventoryInitialState = {
  settings: {
    includeNew: true,
    includeUsed: true,
    maximumMinutesPerSite: 10,
    retryFailedSites: true,
    outputDirectory: "C:\\Dealer Reports",
    outputFileName: "ford-dealer-inventory.xlsx",
  },
  snapshot: {
    id: "visual-fixture",
    status: "completed",
    startedAt: timestamp,
    completedAt: timestamp,
    updatedAt: timestamp,
    currentDealership: undefined,
    sites: [
      { id: "one", submittedUrl: "https://north.example/inventory", normalizedUrl: "https://north.example/inventory", dealershipName: "Northside Ford", status: "complete", method: "json-ld", pagesProcessed: 8, reportedInventoryCount: 42, listingsDiscovered: 42, validFordVins: 40, excluded: 2, duplicatesMerged: 1, retryCount: 0, warnings: [], startedAt: timestamp, completedAt: timestamp },
      { id: "two", submittedUrl: "https://west.example/inventory", normalizedUrl: "https://west.example/inventory", dealershipName: "West Ford", status: "complete-with-warnings", method: "public-json", pagesProcessed: 6, reportedInventoryCount: 31, listingsDiscovered: 30, validFordVins: 29, excluded: 1, duplicatesMerged: 0, retryCount: 0, warnings: ["The website reported 31 results, but only 30 listings were recognized."], startedAt: timestamp, completedAt: timestamp },
      { id: "three", submittedUrl: "https://blocked.example", normalizedUrl: "https://blocked.example/", dealershipName: "Blocked Ford", status: "access-blocked", pagesProcessed: 1, listingsDiscovered: 0, validFordVins: 0, excluded: 0, duplicatesMerged: 0, retryCount: 0, warnings: [], error: "The dealership displayed an access-blocked page.", startedAt: timestamp, completedAt: timestamp },
    ],
    vehicles: [
      { vin: "2FMPK4G93HBC32473", year: 2017, make: "Ford", model: "Edge", trim: "SEL", stockNumber: "U-12", condition: "used", mileage: "68,210", exteriorColor: "Blue", interiorColor: "Black", price: "$18,900", bodyStyle: "SUV", drivetrain: "AWD", engine: "2.0L", transmission: "Automatic", dealershipName: "Northside Ford", submittedUrl: "https://north.example/inventory", sourceUrl: "https://north.example/vehicle/edge", sourceUrls: ["https://north.example/vehicle/edge"], collectedAt: timestamp, method: "json-ld", confidence: "high", warnings: [], conflicts: [], included: true },
      { vin: "2FMPK4G95HBC32474", year: 2017, make: "Ford", model: "Edge", trim: "Titanium", stockNumber: "W-44", condition: "used", mileage: "71,032", exteriorColor: "White", interiorColor: "Ebony", price: "$17,750", bodyStyle: "SUV", drivetrain: "AWD", engine: "2.0L", transmission: "Automatic", dealershipName: "West Ford", submittedUrl: "https://west.example/inventory", sourceUrl: "https://west.example/vehicle/edge", sourceUrls: ["https://west.example/vehicle/edge"], collectedAt: timestamp, method: "public-json", confidence: "high", warnings: ["Duplicate listings were merged."], conflicts: [], included: true },
    ],
    excluded: [{ vinCandidate: "NOT-A-VIN", year: "2024", make: "Ford", model: "F-150", dealershipName: "Northside Ford", submittedUrl: "https://north.example/inventory", sourceUrl: "https://north.example/vehicle/bad", reason: "VIN must contain exactly 17 characters.", collectedAt: timestamp }],
    counts: { websitesTotal: 3, websitesCompleted: 2, websitesWarning: 1, websitesFailed: 1, fordVehicles: 2, validVins: 2, duplicatesMerged: 1, excluded: 3 },
    logs: [{ id: "log", timestamp, level: "warning", message: "Inventory scrape finished with warnings or unresolved websites." }],
    incomplete: true,
    canResume: false,
  },
};

const recallSnapshot = { status: "idle" as const, workflowState: "Pending" as const, updatedAt: timestamp, counts: { total: 0, processed: 0, clear: 0, openRecall: 0, advanceNotice: 0, customerSatisfaction: 0, errors: 0, remaining: 0 }, logs: [], canResumeInterrupted: false };

window.recallAssistant = {
  getInitialState: async () => ({ version: "1.2.0", settings: { outputDirectory: "", sheetName: "", recallSource: "nhtsa", testLimit: 1, pacing: { mode: "safe", delaySeconds: 15 } }, snapshot: recallSnapshot }),
  selectWorkbook: async () => null,
  inspectWorkbook: async () => ({ path: "", fileName: "", sheets: [] }),
  selectOutputDirectory: async () => null,
  saveSettings: async () => undefined,
  startJob: async () => recallSnapshot,
  pause: async () => recallSnapshot,
  resume: async () => recallSnapshot,
  resumeInterrupted: async () => recallSnapshot,
  stopAfterCurrent: async () => recallSnapshot,
  retryErrors: async () => recallSnapshot,
  launchBrowser: async () => ({ ok: true, message: "Chrome ready." }),
  openPath: async () => ({ ok: true }),
  onSnapshot: () => () => undefined,
} satisfies RendererApi;

window.inventoryScraper = {
  getInitialState: async () => initial,
  validateWebsites: async () => ({ accepted: [], rejected: [], duplicateUrls: [] }),
  importWebsites: async () => null,
  selectOutputDirectory: async () => null,
  updateSettings: async (settings) => ({ ...initial.settings, ...settings }),
  start: async () => initial.snapshot,
  resume: async () => initial.snapshot,
  cancel: async () => initial.snapshot,
  retrySite: async () => initial.snapshot,
  setVehicleIncluded: async () => initial.snapshot,
  exportWorkbook: async () => ({ outputPath: "C:\\Dealer Reports\\ford-dealer-inventory.xlsx", reportPath: "C:\\Dealer Reports\\ford-dealer-inventory-scrape-report.json", vehiclesExported: 2, dealerships: 2, incomplete: true }),
  openOutput: async () => ({ ok: true }),
  onSnapshot: () => () => undefined,
} satisfies InventoryRendererApi;

await import("../../src/renderer/main");
