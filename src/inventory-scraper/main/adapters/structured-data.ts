import type { InventoryMethod, VehicleCandidate } from "../../shared/contracts";
import type { AdapterContext, AdapterExtraction, InventoryAdapter, PageSnapshot } from "./types";

const MAX_OBJECTS = 20_000;
const VIN_KEYS = ["vehicleidentificationnumber", "vehiclevin", "vin"];

function ownValue(record: Record<string, unknown>, names: string[]): unknown {
  const entries = Object.entries(record);
  for (const name of names) {
    const found = entries.find(([key]) => key.toLowerCase().replace(/[^a-z0-9]/g, "") === name);
    if (found) return found[1];
  }
  return undefined;
}

function stringValue(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    return record.name ?? record.value ?? record.text ?? "";
  }
  return value;
}

function modelFromName(value: unknown): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  const match = text.match(/(?:19|20)\d{2}\s+Ford\s+(.+?)(?:\s+(?:New|Used|VIN|Stock|\$|at)\b|$)/i);
  return match?.[1]?.trim() ?? "";
}

function candidateFromRecord(record: Record<string, unknown>, context: AdapterContext, method: InventoryMethod): VehicleCandidate | null {
  const vin = ownValue(record, VIN_KEYS);
  if (vin === undefined) return null;
  const name = ownValue(record, ["vehiclename", "name", "title"]);
  const offers = ownValue(record, ["offers"]);
  const offerRecord = offers && typeof offers === "object" && !Array.isArray(offers) ? offers as Record<string, unknown> : {};
  return {
    vin: stringValue(vin),
    year: stringValue(ownValue(record, ["vehicleyear", "vehicleruleadjustedyear", "modeldate", "modelyear", "year"])),
    make: stringValue(ownValue(record, ["vehiclemake", "manufacturer", "make", "brand"])),
    model: stringValue(ownValue(record, ["vehiclemodel", "model"])) || modelFromName(name),
    trim: stringValue(ownValue(record, ["vehicletrim", "vehicleruleadjustedtrim", "vehicleconfiguration", "trim"])),
    stockNumber: stringValue(ownValue(record, ["vehiclestocknumber", "skunumber", "sku", "stocknumber", "stock"])),
    condition: stringValue(ownValue(record, ["vehicletype", "vehiclecondition", "itemcondition", "condition", "newused"])),
    mileage: stringValue(ownValue(record, ["vehiclemileage", "mileagefromodometer", "mileage"])),
    exteriorColor: stringValue(ownValue(record, ["exteriorcolorlabel", "vehiclegenericcolor", "color", "exteriorcolor"])),
    interiorColor: stringValue(ownValue(record, ["interiorcolorlabel", "interiorcolor"])),
    price: stringValue(ownValue(record, ["vehicleinternetprice", "taggingprice", "price"])) || stringValue(ownValue(offerRecord, ["price"])),
    bodyStyle: stringValue(ownValue(record, ["vehiclebodystyle", "vehiclebodytype", "bodystyle", "bodytype"])),
    drivetrain: stringValue(ownValue(record, ["vehicledrivetrain", "drivetrain", "drivewheelconfiguration"])),
    engine: stringValue(ownValue(record, ["vehicleengine", "engine"])),
    transmission: stringValue(ownValue(record, ["vehicletransmission", "transmission"])),
    dealershipName: stringValue(ownValue(record, ["vehiclelocation", "dealername", "seller", "dealer", "dealershipname"])) || context.dealershipName,
    submittedUrl: context.submittedUrl,
    sourceUrl: String(stringValue(ownValue(record, ["vehicledetailurl", "redirectlocation", "url"])) || context.sourceUrl),
    collectedAt: context.collectedAt,
    method,
  };
}

export function extractCandidatesFromUnknown(root: unknown, context: AdapterContext, method: InventoryMethod): VehicleCandidate[] {
  const results: VehicleCandidate[] = [];
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  const seen = new Set<object>();
  let visited = 0;
  while (stack.length && visited < MAX_OBJECTS) {
    const current = stack.pop()!;
    if (current.depth > 14 || current.value === null || typeof current.value !== "object") continue;
    if (seen.has(current.value)) continue;
    seen.add(current.value);
    visited += 1;
    if (Array.isArray(current.value)) {
      for (const value of current.value.slice(0, 10_000)) stack.push({ value, depth: current.depth + 1 });
      continue;
    }
    const record = current.value as Record<string, unknown>;
    const candidate = candidateFromRecord(record, context, method);
    if (candidate) results.push(candidate);
    for (const [key, value] of Object.entries(record)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      stack.push({ value, depth: current.depth + 1 });
    }
  }
  return results;
}

export class StructuredInventoryAdapter implements InventoryAdapter {
  readonly id = "structured-inventory";

  extract(snapshot: PageSnapshot, context: AdapterContext): AdapterExtraction {
    const candidates: VehicleCandidate[] = [];
    for (const value of snapshot.jsonLd) candidates.push(...extractCandidatesFromUnknown(value, context, "json-ld"));
    for (const value of snapshot.inlineJson) candidates.push(...extractCandidatesFromUnknown(value, context, "structured-data"));
    for (const value of snapshot.publicJson) candidates.push(...extractCandidatesFromUnknown(value, context, "public-json"));
    const method: InventoryMethod = snapshot.publicJson.length ? "public-json" : snapshot.jsonLd.length ? "json-ld" : "structured-data";
    return { adapter: this.id, method, candidates, warnings: [] };
  }
}
