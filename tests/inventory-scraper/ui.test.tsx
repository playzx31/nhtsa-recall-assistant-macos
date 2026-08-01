// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/renderer/App";
import type { InventoryInitialState, InventoryRendererApi } from "../../src/inventory-scraper/shared/contracts";
import type { AppInitialState, RendererApi } from "../../src/shared/contracts";

const recallState: AppInitialState = {
  version: "1.2.0",
  settings: { outputDirectory: "", sheetName: "", recallSource: "nhtsa", testLimit: 1, pacing: { mode: "safe", delaySeconds: 15 } },
  snapshot: { status: "idle", workflowState: "Pending", updatedAt: new Date().toISOString(), counts: { total: 0, processed: 0, clear: 0, openRecall: 0, advanceNotice: 0, customerSatisfaction: 0, errors: 0, remaining: 0 }, logs: [], canResumeInterrupted: false },
};
const inventoryState: InventoryInitialState = {
  settings: { includeNew: true, includeUsed: true, maximumMinutesPerSite: 10, retryFailedSites: true, outputDirectory: "", outputFileName: "ford-dealer-inventory.xlsx" },
  snapshot: { status: "idle", updatedAt: new Date().toISOString(), sites: [], vehicles: [], excluded: [], counts: { websitesTotal: 0, websitesCompleted: 0, websitesWarning: 0, websitesFailed: 0, fordVehicles: 0, validVins: 0, duplicatesMerged: 0, excluded: 0 }, logs: [], incomplete: false, canResume: false },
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
  Object.defineProperty(window, "recallAssistant", { configurable: true, value: recallApi });
  Object.defineProperty(window, "inventoryScraper", { configurable: true, value: inventoryApi });
});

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
});
