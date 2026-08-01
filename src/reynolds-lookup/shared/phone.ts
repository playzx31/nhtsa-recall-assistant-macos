export interface OcrPass {
  text: string;
  confidence: number;
}

export type PhoneAnalysis =
  | { status: "FOUND_PHONE" | "MULTIPLE_RESULTS"; phone: string; maskedPhone: string; confidence: number; multipleResults: boolean; visualRowIndex: number }
  | { status: "FOUND_NO_PHONE"; confidence: number }
  | { status: "PHONE_UNREADABLE" | "PHONE_AMBIGUOUS"; confidence: number; reason: string };

const TYPE_MARKER = /^\s*\([A-Z]{1,3}\)\s*/i;
const PERMITTED_PHONE = /^[\d\s().+-]+$/;

export function normalizePhoneCandidate(value: string): string | null {
  const withoutMarker = value.trim().replace(TYPE_MARKER, "").trim();
  if (!withoutMarker || !PERMITTED_PHONE.test(withoutMarker)) return null;
  let digits = withoutMarker.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}

export function phoneCandidates(value: string): string[] {
  const results: string[] = [];
  for (const line of value.split(/\r?\n/)) {
    const normalized = normalizePhoneCandidate(line);
    if (normalized && !results.includes(normalized)) results.push(normalized);
  }
  if (!results.length) {
    const normalized = normalizePhoneCandidate(value);
    if (normalized) results.push(normalized);
  }
  return results;
}

export function maskPhone(phone: string): string {
  return `(***) ***-${phone.slice(-4)}`;
}

export function analyzePhonePasses(passes: OcrPass[], minimumConfidence: number): PhoneAnalysis {
  if (passes.length < 2) return { status: "PHONE_UNREADABLE", confidence: 0, reason: "Two local recognition passes are required." };
  const confidence = Math.min(...passes.map((pass) => pass.confidence));
  const candidateSets = passes.map((pass) => phoneCandidates(pass.text));
  if (passes.every((pass) => !pass.text.trim())) return { status: "FOUND_NO_PHONE", confidence };
  if (confidence < minimumConfidence) return { status: "PHONE_UNREADABLE", confidence, reason: "Local recognition confidence was below the configured safety threshold." };
  if (candidateSets.some((items) => !items.length)) return { status: "PHONE_UNREADABLE", confidence, reason: "A recognition pass could not validate a complete telephone number." };
  const first = candidateSets[0][0];
  if (!candidateSets.every((items) => items[0] === first)) return { status: "PHONE_AMBIGUOUS", confidence, reason: "Independent local recognition passes disagreed." };
  const multipleResults = candidateSets.some((items) => items.length > 1);
  return {
    status: multipleResults ? "MULTIPLE_RESULTS" : "FOUND_PHONE",
    phone: first,
    maskedPhone: maskPhone(first),
    confidence,
    multipleResults,
    visualRowIndex: 1,
  };
}

export function maskVin(vin: string): string {
  return vin.length <= 8 ? "********" : `${vin.slice(0, 4)}*********${vin.slice(-4)}`;
}
