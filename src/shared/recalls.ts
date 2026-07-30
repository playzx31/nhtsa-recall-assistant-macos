import type { RecallCard, RecallResult } from "./contracts";

function uniqueInOrder(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = value.trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function classifyRecallCards(vin: string, cards: RecallCard[]): RecallResult {
  const openRecalls: string[] = [];
  const advanceNotices: string[] = [];
  for (const card of cards) {
    const number = card.manufacturerRecallNumber.trim();
    if (!number) throw new Error("An unrepaired recall card is missing its Manufacturer Recall Number.");
    if (/remedy\s+not\s+yet\s+available/i.test(card.recallStatus)) advanceNotices.push(number);
    else openRecalls.push(number);
  }
  const open = uniqueInOrder(openRecalls);
  const advance = uniqueInOrder(advanceNotices);
  return { vin, source: "nhtsa", openRecalls: open, advanceNotices: advance, customerSatisfaction: [], clear: cards.length === 0 };
}

export function joinedRecallNumbers(values: string[]): string {
  return values.join("; ");
}
