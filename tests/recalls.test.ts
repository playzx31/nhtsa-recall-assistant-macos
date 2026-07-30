import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RecallCard } from "../src/shared/contracts";
import { classifyRecallCards } from "../src/shared/recalls";
import { validateVin } from "../src/shared/vin";

interface Fixture {
  vin: string;
  zeroConfirmed: boolean;
  cards: RecallCard[];
  expected: { openRecalls: string[]; advanceNotices: string[]; clear: boolean };
}

async function fixture(name: string): Promise<Fixture> {
  return JSON.parse(await fs.readFile(path.join(__dirname, "fixtures", name), "utf8")) as Fixture;
}

describe("recall classification fixtures", () => {
  it.each(["advance-notice.json", "open-recall.json", "clear.json", "mixed-and-duplicates.json"])("classifies %s", async (name) => {
    const data = await fixture(name);
    const result = classifyRecallCards(data.vin, data.cards);
    expect(result).toMatchObject(data.expected);
  });

  it("classifies multiple recalls in one category in page order", () => {
    const result = classifyRecallCards("VIN", [
      { manufacturerRecallNumber: "A1", recallStatus: "Recall Incomplete" },
      { manufacturerRecallNumber: "B2", recallStatus: "Recall Incomplete" },
    ]);
    expect(result.openRecalls).toEqual(["A1", "B2"]);
  });

  it("classifies one recall into each category without cross-writing", async () => {
    const data = await fixture("mixed-and-duplicates.json");
    const result = classifyRecallCards(data.vin, data.cards.slice(0, 2));
    expect(result.openRecalls).toEqual(["24S55"]);
    expect(result.advanceNotices).toEqual(["25S87"]);
  });
});

describe("VIN validation", () => {
  it("accepts the demonstration VIN after normalization", () => {
    expect(validateVin(" 2fmpk4g93hbc32473 ")).toEqual({ valid: true, vin: "2FMPK4G93HBC32473" });
  });

  it.each(["SHORT", "2FMPK4G93HBC3247I", "2FMPK4G93HBC32474"])("rejects invalid VIN %s", (vin) => {
    expect(validateVin(vin).valid).toBe(false);
  });
});
