import { describe, expect, it } from "vitest";
import {
  classifyFordCampaignCards,
  fordVinTransitionMode,
  formatFordCampaigns,
  isFordAdvanceNoticeAvailability,
  isFordLocationDialogText,
  isFordTroubleshootingText,
  isVerifiedFordResult,
  isVerifiedFreshFordResult,
  normalizeFordVin,
  normalizeFordCampaignCode,
  uniqueFordCodesInOrder,
} from "../src/shared/ford";

describe("Ford campaign helpers", () => {
  it.each([
    ["25S87/25V544", "25S87"],
    ["26S28/26V237", "26S28"],
    ["18N03", "18N03"],
    [" 20m04 ", "20M04"],
  ])("normalizes %s", (input, expected) => {
    expect(normalizeFordCampaignCode(input)).toBe(expected);
  });

  it("deduplicates in website order and formats with comma-space", () => {
    const values = ["18N03", "20M04", "18n03", "25N17"];
    expect(uniqueFordCodesInOrder(values)).toEqual(["18N03", "20M04", "25N17"]);
    expect(formatFordCampaigns(values)).toBe("18N03, 20M04, 25N17");
    expect(formatFordCampaigns([])).toBe("");
  });

  it("recognizes Ford location prompts without matching recall details", () => {
    expect(isFordLocationDialogText("Use your location to find a dealer near you")).toBe(true);
    expect(isFordLocationDialogText("Enter ZIP code to update your location")).toBe(true);
    expect(isFordLocationDialogText("Recall service not available right now.")).toBe(false);
  });

  it("recognizes Ford's temporary troubleshooting state without matching normal results", () => {
    expect(isFordTroubleshootingText("We're having trouble processing your request. Please try again later.")).toBe(true);
    expect(isFordTroubleshootingText("Safety and Environmental Recalls 26S28 Recall incomplete")).toBe(false);
  });

  it("accepts an exact matching Ford result after a verified DOM update", () => {
    const vin = "2FMPK4G93HBC32473";
    expect(isVerifiedFreshFordResult(vin, vin, true, "same result", "same result", 4)).toBe(true);
    expect(isVerifiedFreshFordResult(vin, "1FTFX1EF7HKE23408", true, "new result", "old result", 4)).toBe(false);
    expect(isVerifiedFreshFordResult(vin, vin, true, "same result", "same result", 0)).toBe(false);
  });

  it("normalizes VIN evidence before safety comparisons", () => {
    const vin = "2FMPK4G93HBC32473";
    expect(normalizeFordVin(`  ${vin.toLowerCase()}\n`)).toBe(vin);
    expect(isVerifiedFordResult(vin, ` ${vin.toLowerCase()} `, true, "VIN-specific Ford result")).toBe(true);
    expect(isVerifiedFordResult(vin, "1FTFX1EF7HKE23408", true, "VIN-specific Ford result")).toBe(false);
  });

  it("keeps the first VIN on normal Search and marks every later VIN for post-Search refresh", () => {
    expect(fordVinTransitionMode("", "")).toBe("initial");
    expect(fordVinTransitionMode("1FTFW1E5XPKG15429", "")).toBe("subsequent");
    expect(fordVinTransitionMode("", "1FTFW1E5XPKG15429")).toBe("subsequent");
  });
});

describe("Ford Advance Notice classification", () => {
  it("recognizes the exact unavailable-service banner by itself", () => {
    expect(isFordAdvanceNoticeAvailability("Recall service not available right now.")).toBe(true);
  });

  it("uses the selected card's unavailable-service region", () => {
    const result = classifyFordCampaignCards("2FMPK4G93HBC32473", [{
      category: "safety",
      campaignValue: "25S87/25V544",
      availabilityText: "Recall service not available right now. We have a remedy but parts are not available right now. We will inform you when the service is available.",
    }]);
    expect(result.openRecalls).toEqual([]);
    expect(result.advanceNotices).toEqual(["25S87"]);
  });

  it("does not treat Recall incomplete alone as Advance Notice", () => {
    expect(isFordAdvanceNoticeAvailability("Recall incomplete")).toBe(false);
    const result = classifyFordCampaignCards("VIN", [{
      category: "safety",
      campaignValue: "26S28/26V237",
      availabilityText: "Schedule your free recall service with a dealer.",
    }]);
    expect(result.openRecalls).toEqual(["26S28"]);
    expect(result.advanceNotices).toEqual([]);
  });

  it("supports equivalent structured parts-unavailable wording", () => {
    expect(isFordAdvanceNoticeAvailability("Parts are not currently available for the repair. Ford will notify the owner when service becomes available.")).toBe(true);
  });
});

describe("Ford category and page-boundary safety", () => {
  it("classifies every safety card independently and preserves website order", () => {
    const result = classifyFordCampaignCards("VIN", [
      { category: "safety", campaignValue: "26S28/26V237", availabilityText: "Schedule service now." },
      { category: "safety", campaignValue: "25S87/25V544", availabilityText: "Recall service not available right now." },
      { category: "safety", campaignValue: "24S55/24V444", availabilityText: "Repair service is available." },
      { category: "safety", campaignValue: "26S28/26V237", availabilityText: "Schedule service now." },
    ]);
    expect(result.openRecalls).toEqual(["26S28", "24S55"]);
    expect(result.advanceNotices).toEqual(["25S87"]);
  });

  it("keeps safety, Advance Notice, and CSP collections isolated", () => {
    const result = classifyFordCampaignCards("1FTFX1EF7HKE23408", [
      { category: "safety", campaignValue: "26S28/26V237", availabilityText: "Schedule your free recall service with a dealer." },
      { category: "customer-satisfaction", campaignValue: "18N03" },
      { category: "customer-satisfaction", campaignValue: "20M04" },
      { category: "customer-satisfaction", campaignValue: "18N03" },
    ]);
    expect(result.openRecalls).toEqual(["26S28"]);
    expect(result.advanceNotices).toEqual([]);
    expect(result.customerSatisfaction).toEqual(["18N03", "20M04"]);
  });

  it("ignores Recent Recalls and cannot collect a remedy-paragraph code", () => {
    const result = classifyFordCampaignCards("VIN", [
      { category: "safety", campaignValue: "26S28/26V237", availabilityText: "Schedule service now." },
      { category: "recent", campaignValue: "24S55" },
    ]);
    expect(result.openRecalls).toEqual(["26S28"]);
    expect(result.customerSatisfaction).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("26N04");
    expect(JSON.stringify(result)).not.toContain("24S55");
  });
});
