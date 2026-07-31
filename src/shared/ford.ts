import type { RecallResult } from "./contracts";

export type FordCampaignCategory = "safety" | "customer-satisfaction" | "recent";

export interface FordCampaignCard {
  category: FordCampaignCategory;
  campaignValue: string;
  availabilityText?: string;
  title?: string;
}

export type FordVinTransitionMode = "initial" | "subsequent";

export function normalizeFordVin(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

export function normalizeFordCampaignCode(value: string): string {
  const firstComponent = value.trim().toUpperCase().split("/", 1)[0]
    .replace(/^[^A-Z0-9]+|[^A-Z0-9-]+$/g, "")
    .trim();
  if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(firstComponent)) return "";
  return firstComponent;
}

export function uniqueFordCodesInOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const code = normalizeFordCampaignCode(value);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    result.push(code);
  }
  return result;
}

export function formatFordCampaigns(values: string[]): string {
  return uniqueFordCodesInOrder(values).join(", ");
}

export function isFordLocationDialogText(value: string): boolean {
  const text = value.replace(/\s+/g, " ").trim();
  return /(?:use|share|allow|choose|enter|confirm|update|detect|find).{0,60}(?:location|zip|postal)|(?:location|zip|postal).{0,60}(?:dealer|near you|use|share|allow|choose|enter|confirm|update|detect|find)/i.test(text);
}

export function isFordTroubleshootingText(value: string): boolean {
  const normalized = value.replace(/\s+/g, " ").trim();
  return /(?:we(?:'|’)re having trouble|we are having trouble|something went wrong|temporarily unavailable|unable to (?:process|complete) (?:your )?request|please try again later|troubleshooting)/i.test(normalized);
}

export function isVerifiedFreshFordResult(
  expectedVin: string,
  displayedVin: string,
  recognized: boolean,
  fingerprint: string,
  previousFingerprint: string,
  mutations: number,
): boolean {
  return normalizeFordVin(displayedVin) === normalizeFordVin(expectedVin)
    && recognized
    && fingerprint.length > 0
    && (fingerprint !== previousFingerprint || mutations > 0);
}

export function isVerifiedFordResult(expectedVin: string, displayedVin: string, recognized: boolean, fingerprint: string): boolean {
  return normalizeFordVin(displayedVin) === normalizeFordVin(expectedVin)
    && recognized
    && fingerprint.length > 0;
}

export function fordVinTransitionMode(lastCompletedVin: string, displayedVin: string): FordVinTransitionMode {
  return normalizeFordVin(lastCompletedVin) || normalizeFordVin(displayedVin) ? "subsequent" : "initial";
}

export function isFordAdvanceNoticeAvailability(value: string): boolean {
  const text = value.replace(/\s+/g, " ").trim().toLowerCase();
  if (!text) return false;
  const unavailableTiming = "(?:(?:currently|yet|right now) )?available(?: (?:currently|yet|right now))?";
  if (new RegExp(`recall service (?:is )?(?:not|isn't) ${unavailableTiming}`).test(text)) return true;
  const unavailablePartsOrService = new RegExp(`(?:parts?|service) (?:are|is) (?:not|isn't) ${unavailableTiming}`).test(text);
  const futureNotice = /(?:we|ford) will (?:inform|notify|contact) (?:you|the owner)|when (?:the )?(?:service|parts?|remedy) (?:is|are|becomes?) available/.test(text);
  return unavailablePartsOrService && futureNotice;
}

export function classifyFordCampaignCards(vin: string, cards: FordCampaignCard[]): RecallResult {
  const recalls: string[] = [];
  const advanceNotices: string[] = [];
  const customerSatisfaction: string[] = [];

  for (const card of cards) {
    // The adapter only creates cards from a selected panel's dedicated Campaign field.
    // General Recent Recalls content is never a VIN-specific result source.
    if (card.category === "recent") continue;
    const code = normalizeFordCampaignCode(card.campaignValue);
    if (!code) throw new Error(`Ford returned an unexpected Campaign value${card.title ? ` for ${card.title}` : ""}.`);
    if (card.category === "customer-satisfaction") {
      customerSatisfaction.push(code);
      continue;
    }
    // "Recall incomplete" alone is not Advance Notice. Only the selected panel's
    // structured service/parts-unavailable region is passed as availabilityText.
    if (isFordAdvanceNoticeAvailability(card.availabilityText ?? "")) advanceNotices.push(code);
    else recalls.push(code);
  }

  const openRecalls = uniqueFordCodesInOrder(recalls);
  const advance = uniqueFordCodesInOrder(advanceNotices);
  const satisfaction = uniqueFordCodesInOrder(customerSatisfaction);
  return {
    vin,
    source: "ford",
    openRecalls,
    advanceNotices: advance,
    customerSatisfaction: satisfaction,
    clear: openRecalls.length === 0 && advance.length === 0 && satisfaction.length === 0,
  };
}
