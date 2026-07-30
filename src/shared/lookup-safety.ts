export interface LookupEvidence {
  expectedVin: string;
  displayedVins: string[];
  previousFingerprint: string;
  currentFingerprint: string;
  domMutated: boolean;
  cardCount: number;
  zeroConfirmed: boolean;
}

export type LookupSafetyFailure = "stale" | "vin-mismatch" | "unrecognized";

export class LookupSafetyError extends Error {
  constructor(message: string, readonly failure: LookupSafetyFailure) { super(message); }
}

export function isConfirmedZeroResultText(value: string): boolean {
  const normalized = value.replace(/\s+/g, " ").trim();
  return /^0\s*Unrepaired Recalls\s*associated with this VIN\.?$/i.test(normalized);
}

export function verifyLookupEvidence(evidence: LookupEvidence): void {
  if (!evidence.domMutated || evidence.currentFingerprint === evidence.previousFingerprint) {
    throw new LookupSafetyError("The prior NHTSA result did not change. Nothing was saved.", "stale");
  }
  if (!evidence.displayedVins.includes(evidence.expectedVin)) {
    throw new LookupSafetyError(`The displayed result VIN does not match ${evidence.expectedVin}. Nothing was saved.`, "vin-mismatch");
  }
  if (evidence.cardCount === 0 && !evidence.zeroConfirmed) {
    throw new LookupSafetyError("The result was neither a recognized recall list nor a confirmed zero-result state.", "unrecognized");
  }
}
