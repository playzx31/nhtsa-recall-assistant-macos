import { describe, expect, it } from "vitest";
import {
  isExpectedFreshResult,
  resultFingerprintFromBodyText,
  type ResultReadinessState,
} from "../src/main/services/browser";

const vin = "2FMPK4G93HBC32473";
const priorUrl = "https://www.nhtsa.gov/recalls";

function state(bodyText: string, url = `${priorUrl}?vymm=${vin}`, mutations = 0): ResultReadinessState {
  return {
    url,
    bodyText,
    fingerprint: resultFingerprintFromBodyText(bodyText),
    mutations,
  };
}

describe("navigation-safe NHTSA result readiness", () => {
  it("accepts a fully navigated recall result when the old mutation observer was erased", () => {
    const result = state(`2017 FORD EDGE VIN: ${vin} 1 Unrepaired Recalls associated with this VIN Manufacturer Recall Number 25S87 Recall Status Recall Incomplete, remedy not yet available`);
    expect(result.mutations).toBe(0);
    expect(isExpectedFreshResult(result, vin, priorUrl, "")).toBe(true);
  });

  it("accepts a verified zero-result navigation", () => {
    const result = state(`2017 FORD EDGE VIN: ${vin} 0 Unrepaired Recalls associated with this VIN`);
    expect(isExpectedFreshResult(result, vin, priorUrl, "")).toBe(true);
  });

  it("waits until recall details are present for a nonzero result", () => {
    const result = state(`2017 FORD EDGE VIN: ${vin} 1 Unrepaired Recalls associated with this VIN`);
    expect(isExpectedFreshResult(result, vin, priorUrl, "")).toBe(false);
  });

  it("rejects a result URL assigned to another VIN", () => {
    const body = `2017 FORD EDGE VIN: ${vin} 1 Unrepaired Recalls associated with this VIN Manufacturer Recall Number 25S87`;
    const result = state(body, `${priorUrl}?vymm=2FMPK4G95HBC32474`);
    expect(isExpectedFreshResult(result, vin, priorUrl, "")).toBe(false);
  });

  it("rejects a stale result that neither navigated nor mutated", () => {
    const body = `2017 FORD EDGE VIN: ${vin} 1 Unrepaired Recalls associated with this VIN Manufacturer Recall Number 25S87`;
    const result = state(body);
    expect(isExpectedFreshResult(result, vin, result.url, result.fingerprint)).toBe(false);
  });

  it("does not mistake the static zero-recall FAQ for a lookup result", () => {
    const faq = `If the vehicle has no unrepaired recalls, you will see the message: \"0 unrepaired recalls associated with this VIN.\"`;
    expect(resultFingerprintFromBodyText(faq)).toBe("");
    expect(isExpectedFreshResult(state(faq), vin, priorUrl, "")).toBe(false);
  });
});
