import { describe, expect, it } from "vitest";
import { isConfirmedZeroResultText, LookupSafetyError, verifyLookupEvidence } from "../src/shared/lookup-safety";

const expectedVin = "2FMPK4G93HBC32473";
const base = {
  expectedVin,
  displayedVins: [expectedVin],
  previousFingerprint: "old result",
  currentFingerprint: "new result",
  domMutated: true,
  cardCount: 1,
  zeroConfirmed: false,
};

describe("lookup row-safety", () => {
  it("rejects stale results from the previous VIN", () => {
    expect(() => verifyLookupEvidence({ ...base, currentFingerprint: "old result" })).toThrowError(LookupSafetyError);
  });

  it("rejects a displayed VIN mismatch", () => {
    expect(() => verifyLookupEvidence({ ...base, displayedVins: ["2FMPK4G95HBC32474"] })).toThrow(/does not match/);
  });

  it("accepts a confirmed zero unrepaired recall result", () => {
    expect(() => verifyLookupEvidence({ ...base, cardCount: 0, zeroConfirmed: true })).not.toThrow();
  });

  it("does not convert an unrecognized blank layout into clear", () => {
    expect(() => verifyLookupEvidence({ ...base, cardCount: 0, zeroConfirmed: false })).toThrow(/neither/);
  });

  it("accepts only the compact zero-result counter, never the static FAQ sentence", () => {
    expect(isConfirmedZeroResultText("0 Unrepaired Recalls associated with this VIN")).toBe(true);
    expect(isConfirmedZeroResultText('If the vehicle has no unrepaired recalls, you will see the message: "0 unrepaired recalls associated with this VIN."')).toBe(false);
  });
});
