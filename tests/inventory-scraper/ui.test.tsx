// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/renderer/App";
import type { InventoryInitialState, InventoryRendererApi, WebsiteValidationResult } from "../../src/inventory-scraper/shared/contracts";
import type { AppInitialState, RendererApi } from "../../src/shared/contracts";
import type { ReynoldsInitialState, ReynoldsRendererApi } from "../../src/reynolds-lookup/shared/contracts";

const recallState: AppInitialState = {
  version: "1.2.0",
  settings: { outputDirectory: "", sheetName: "", recallSource: "nhtsa", testLimit: 1, pacing: { mode: "safe", delaySeconds: 15 } },
  snapshot: { status: "idle", workflowState: "Pending", updatedAt: new Date().toISOString(), counts: { total: 0, processed: 0, clear: 0, openRecall: 0, advanceNotice: 0, customerSatisfaction: 0, errors: 0, remaining: 0 }, logs: [], canResumeInterrupted: false },
};
const inventoryState: InventoryInitialState = {
  settings: { includeNew: false, includeUsed: true, maximumMinutesPerSite: 10, retryFailedSites: true, outputDirectory: "", outputFileName: "used-ford-inventory.xlsx" },
  snapshot: { status: "idle", updatedAt: new Date().toISOString(), sites: [], vehicles: [], excluded: [], counts: { websitesTotal: 0, websitesCompleted: 0, websitesWarning: 0, websitesFailed: 0, fordVehicles: 0, validVins: 0, duplicatesMerged: 0, excluded: 0 }, logs: [], incomplete: false, canResume: false },
};
const reynoldsState: ReynoldsInitialState = {
  settings: { outputDirectory: "", sheetName: "", overwriteExisting: false, pollIntervalMs: 650, resultTimeoutMs: 30_000, stableConfirmations: 3, maximumVinEntryRetries: 2, minimumOcrConfidence: 80, multipleResultsPolicy: "first-confident" },
  snapshot: { status: "idle", workflowState: "IDLE", updatedAt: new Date().toISOString(), searchTriggerCount: 0, ocrStatus: "idle", counts: { totalRows: 0, eligible: 0, processed: 0, phonesFound: 0, noRecords: 0, foundWithoutPhone: 0, multipleResults: 0, skippedExisting: 0, blankVins: 0, invalidVins: 0, needsReview: 0, errors: 0, remaining: 0 }, logs: [], canResume: false, connection: { supported: true, connected: false, message: "Waiting" } },
};

beforeEach(() => {
  const recallApi = {
    getInitialState: vi.fn(async () => recallState),
    saveSettings: vi.fn(async () => undefined),
    onSnapshot: vi.fn(() => () => undefined),
  } as unknown as RendererApi;
  const inventoryApi = {
    getInitialState: vi.fn(async () => inventoryState),
    updateSettings: vi.fn(async (settings) => ({ ...inventoryState.settings, ...settings })),
    onSnapshot: vi.fn(() => () => undefined),
  } as unknown as InventoryRendererApi;
  const reynoldsApi = {
    getInitialState: vi.fn(async () => reynoldsState),
    testConnection: vi.fn(async () => ({ supported: true, connected: false, message: "Waiting" })),
    onSnapshot: vi.fn(() => () => undefined),
  } as unknown as ReynoldsRendererApi;
  Object.defineProperty(window, "recallAssistant", { configurable: true, value: recallApi });
  Object.defineProperty(window, "inventoryScraper", { configurable: true, value: inventoryApi });
  Object.defineProperty(window, "reynoldsLookup", { configurable: true, value: reynoldsApi });
});
afterEach(() => cleanup());

describe("application-area isolation", () => {
  it("opens on Recall Tester and switches to Inventory Scraper without unmounting recall state", async () => {
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByText("v1.2.0")).toBeTruthy());
    expect(screen.getByText("Spreadsheet setup")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Inventory Scraper/i }));
    expect(screen.getByText("Dealership website list")).toBeTruthy();
    const recallArea = screen.getByText("Spreadsheet setup").closest(".app-area-hidden");
    expect(recallArea).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Recall Tester/i }));
    expect(screen.getByText("Spreadsheet setup").closest(".app-area-active")).not.toBeNull();
    expect(container.querySelector(".inventory-dashboard")).not.toBeNull();
  });

  it("switches to Reynolds Phone Lookup without unmounting either protected area", async () => {
    const { container } = render(<App />);
    await waitFor(() => expect(screen.getByText("v1.2.0")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Reynolds Phone Lookup/i }));
    expect(screen.getByText("Authorized Reynolds screen")).toBeTruthy();
    expect(screen.getByText("No point calibration required")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Calibrate Screen/i })).toBeNull();
    expect(screen.getByText("Spreadsheet setup").closest(".app-area-hidden")).not.toBeNull();
    expect(container.querySelector(".inventory-dashboard")?.closest(".app-area-hidden")).not.toBeNull();
    expect(container.querySelector(".reynolds-dashboard")?.closest(".app-area-active")).not.toBeNull();
  });

  it("starts all accepted websites while safely skipping rejected pasted lines", async () => {
    const validation: WebsiteValidationResult = {
      accepted: [{ id: "site-valid", originalUrl: "https://dealer.example/", normalizedUrl: "https://dealer.example/", hostname: "dealer.example", domainDuplicate: false, warnings: [] }],
      rejected: [{ originalUrl: "not a website", reason: "The website address is incomplete or malformed." }],
      duplicateUrls: [],
    };
    const start = vi.fn(async () => ({ ...inventoryState.snapshot, status: "running" as const, counts: { ...inventoryState.snapshot.counts, websitesTotal: 1 } }));
    Object.defineProperty(window, "inventoryScraper", { configurable: true, value: {
      getInitialState: vi.fn(async () => inventoryState),
      updateSettings: vi.fn(async (settings) => ({ ...inventoryState.settings, ...settings })),
      validateWebsites: vi.fn(async () => validation),
      start,
      onSnapshot: vi.fn(() => () => undefined),
    } as unknown as InventoryRendererApi });

    render(<App />);
    await waitFor(() => expect(screen.getByText("v1.2.0")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Inventory Scraper/i }));
    fireEvent.change(screen.getByLabelText("Paste one dealership website per line"), { target: { value: "https://dealer.example/\nnot a website" } });
    fireEvent.click(screen.getByRole("button", { name: /Validate websites/i }));
    await waitFor(() => expect(screen.getByText(/1 rejected entry will be skipped/i)).toBeTruthy());
    const startButton = screen.getByRole("button", { name: /Start used Ford scrape/i }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(false);
    fireEvent.click(startButton);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ websites: validation.accepted }));
  });
});
