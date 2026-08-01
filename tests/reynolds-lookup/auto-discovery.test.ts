import { describe, expect, it } from "vitest";
import { discoverReynoldsScreen, type ReynoldsLayoutWord } from "../../src/reynolds-lookup/main/auto-discovery";

function word(text: string, x: number, y: number, width = Math.max(18, text.length * 8), height = 18): ReynoldsLayoutWord {
  return { text, confidence: 94, rect: { x, y, width, height } };
}

const words = [
  word("(SVC", 20, 20), word("No", 65, 20), word("Appointment", 92, 20), word("Read)", 185, 20),
  word("ERA", 240, 20), word("IGNITE", 275, 20), word("01/01", 340, 20),
  word("Search", 30, 80), word("Customers", 92, 80), word("and", 180, 80), word("Vehicles", 217, 80),
  word("VIN", 100, 200, 28), word("Email", 100, 250, 42),
  word("Results", 20, 320, 54),
  word("Name", 20, 350, 42), word("ID", 66, 350, 18), word("Name", 120, 350, 42), word("Address", 300, 350, 60),
  word("City/State", 560, 350, 82), word("Phone", 700, 350, 48), word("Type", 860, 350, 36),
  word("Zip", 930, 350, 24), word("Code", 958, 350, 34), word("Email", 1020, 350, 42),
  word("Vehicle", 25, 650, 58),
];

const layout = {
  text: "(SVC - No Appointment Read) - ERA - IGNITE - 01/01 Search Customers and Vehicles VIN Email Name ID Name Address Phone Type Email Vehicle",
  confidence: 93,
  words,
};

describe("automatic Reynolds screen discovery", () => {
  it("uses a nearby Windows accessibility Edit control without any point calibration", () => {
    const profile = discoverReynoldsScreen({
      windowTitle: "(SVC - No Appointment Read) - ERA - IGNITE - 01/01",
      clientWidth: 1400, clientHeight: 900, dpi: 120, layout,
      automationElements: [{ name: "VIN", automationId: "vinSearch", controlType: "ControlType.Edit", className: "Edit", enabled: true, keyboardFocusable: true, rect: { x: 150, y: 192, width: 260, height: 32 } }],
    });
    expect(profile.source).toBe("automatic");
    expect(profile.vinLocator).toBe("accessibility");
    expect(profile.vinClickPoint).toEqual({ x: 280, y: 208 });
    expect(profile.phoneDataRegion.x).toBeLessThan(700);
    expect(profile.phoneDataRegion.x + profile.phoneDataRegion.width).toBeLessThan(860);
    expect(profile.resultsRegion.y + profile.resultsRegion.height).toBeLessThan(650);
  });

  it("falls back to the label-adjacent VIN field while still verifying safe bounds", () => {
    const profile = discoverReynoldsScreen({ windowTitle: "ERA - IGNITE", clientWidth: 1400, clientHeight: 900, dpi: 96, layout, automationElements: [] });
    expect(profile.vinLocator).toBe("visual-anchor");
    expect(profile.vinClickPoint.x).toBeGreaterThan(128);
    expect(profile.vinClickPoint.x).toBeLessThan(profile.vinInputRegion.x + profile.vinInputRegion.width);
    expect(profile.confidence).toBeGreaterThan(0.62);
  });

  it("infers the bounded Phone column from City/State and Type when small-text OCR drops only Phone", () => {
    const droppedPhone = { ...layout, words: words.filter((item) => item.text !== "Phone") };
    const profile = discoverReynoldsScreen({ windowTitle: "ERA - IGNITE", clientWidth: 1400, clientHeight: 900, dpi: 96, layout: droppedPhone, automationElements: [] });
    expect(profile.phoneDataRegion.x).toBeGreaterThan(642);
    expect(profile.phoneDataRegion.x + profile.phoneDataRegion.width).toBeLessThan(860);
    expect(profile.confidence).toBeGreaterThan(0.62);
  });

  it("uses the exact native ERA-IGNITE window identity when compact-layout OCR drops the tiny connection banner", () => {
    const bodyOnlyWords = words.filter((item) => item.rect.y !== 20);
    const bodyOnlyLayout = { ...layout, text: "Search Customers and Vehicles VIN Email Name ID Name Address City/State Phone Type Zip Code Email Vehicle", words: bodyOnlyWords };
    const profile = discoverReynoldsScreen({
      windowTitle: "(SVC - No Appointment Read)- ERA - IGNITE - 01/01",
      clientWidth: 1400, clientHeight: 900, dpi: 96, layout: bodyOnlyLayout, automationElements: [],
    });
    expect(profile.connectionRegion).toEqual({ x: 0, y: 0, width: 500, height: 40 });
    expect(() => discoverReynoldsScreen({ ...profile, windowTitle: "Unrelated customer screen", layout: bodyOnlyLayout, automationElements: [] })).toThrow(/connection indicator/);
  });

  it("infers the Search Criteria VIN field from the neighboring Email row instead of selecting a lower VIN header", () => {
    const droppedSearchVin = { ...layout, words: words.filter((item) => item.text !== "VIN") };
    const profile = discoverReynoldsScreen({
      windowTitle: "(SVC - No Appointment Read)- ERA - IGNITE - 01/01",
      clientWidth: 1400, clientHeight: 900, dpi: 96, layout: droppedSearchVin, automationElements: [],
    });
    expect(profile.vinInputRegion.y).toBeLessThan(250);
    expect(profile.vinClickPoint.y).toBeLessThan(250);
    expect(profile.phoneDataRegion.y).toBeGreaterThan(profile.vinClickPoint.y);
  });

  it("refuses the wrong page or a layout without a safe adjacent Type boundary", () => {
    expect(() => discoverReynoldsScreen({ windowTitle: "ERA", clientWidth: 1400, clientHeight: 900, dpi: 96, layout: { ...layout, text: "Vehicle Inquiry" }, automationElements: [] })).toThrow(/Search Customers and Vehicles/);
    expect(() => discoverReynoldsScreen({ windowTitle: "ERA", clientWidth: 1400, clientHeight: 900, dpi: 96, layout: { ...layout, words: words.filter((item) => item.text !== "Type") }, automationElements: [] })).toThrow(/Type column/);
  });
});
