import type { VehicleCandidate } from "../../shared/contracts";
import type { AdapterContext, AdapterExtraction, InventoryAdapter, PageCardSnapshot, PageSnapshot } from "./types";

const VIN_PATTERN = /\b[A-HJ-NPR-Z0-9]{17}\b/i;

function attribute(card: PageCardSnapshot, names: string[]): string {
  for (const name of names) {
    const direct = card.attributes[name];
    if (direct) return direct;
    const found = Object.entries(card.attributes).find(([key]) => key.replace(/^data-/, "").replace(/[^a-z0-9]/gi, "").toLowerCase() === name.replace(/[^a-z0-9]/gi, "").toLowerCase());
    if (found?.[1]) return found[1];
  }
  return "";
}

const NEXT_FIELD = "VIN|Stock(?: Number| #)?|Trim|Mileage|Exterior(?: Color)?|Interior(?: Color)?|Price|Drivetrain|Engine|Transmission|Body(?: Style)?|Retail Price|Your Price";

function textField(text: string, label: string): string {
  const match = text.match(new RegExp(`\\b${label}\\s*[:#-]?\\s*(.+?)(?=\\s+\\b(?:${NEXT_FIELD})\\b|$)`, "i"));
  return match?.[1]?.trim() ?? "";
}

function titleParts(card: PageCardSnapshot): { year: string; make: string; model: string } {
  const title = attribute(card, ["data-title", "data-vehicle-name"]) || card.text;
  const match = title.match(/\b((?:19|20)\d{2})\s+(Ford)\s+([A-Za-z0-9][A-Za-z0-9 -]{0,80}?)(?=\s*(?:VIN|Stock|New|Used|Price|Mileage|Exterior|Interior|Front Wheel Drive|Rear Wheel Drive|All Wheel Drive|AWD|4WD|FWD|RWD|Your Price)\b|[|,;\n]|$)/i);
  return { year: match?.[1] ?? "", make: match?.[2] ?? "", model: match?.[3]?.trim() ?? "" };
}

function mileageField(text: string): string {
  const labeled = text.match(/\bMileage\s*[:#-]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:miles?|mi)?)/i)?.[1]?.trim();
  if (labeled) return labeled;
  const plain = text.match(/(?:^|\s)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(miles?|mi)\b/i);
  return plain ? `${plain[1]} ${plain[2]}` : "";
}

function mileageValue(card: PageCardSnapshot): string {
  const raw = attribute(card, ["data-mileage", "mileage", "data-displaymileage"]);
  if (!raw) return mileageField(card.text);
  const digits = raw.replace(/,/g, "").trim();
  return /^\d+$/.test(digits) ? `${Number(digits).toLocaleString("en-US")} miles` : raw;
}

function cardCandidate(card: PageCardSnapshot, context: AdapterContext): VehicleCandidate | null {
  const vin = attribute(card, ["data-vin", "data-vehicle-vin", "vin"]) || card.text.match(VIN_PATTERN)?.[0] || card.href.match(VIN_PATTERN)?.[0] || "";
  if (!vin) return null;
  const title = titleParts(card);
  const mileage = mileageValue(card);
  const explicitCondition = attribute(card, ["data-condition", "data-new-used", "condition"])
    || (/\bpre-owned|\bused\b/i.test(card.text) ? "used" : /\bcondition\s*[:#-]?\s*new\b/i.test(card.text) ? "new" : "");
  return {
    vin,
    year: attribute(card, ["data-year", "data-model-year", "year", "data-displayyear"]) || title.year,
    make: attribute(card, ["data-make", "make", "data-displaymake"]) || title.make,
    model: attribute(card, ["data-model", "model", "data-displaymodel"]) || title.model,
    trim: attribute(card, ["data-trim", "trim", "data-displaytrim"]) || textField(card.text, "Trim"),
    stockNumber: attribute(card, ["data-stock-number", "data-stock", "stock"]) || textField(card.text, "Stock(?: Number| #)?"),
    condition: explicitCondition || (/\d/.test(mileage) ? "used" : ""),
    mileage,
    exteriorColor: attribute(card, ["data-exterior-color", "exteriorcolor", "data-displayextcolor"]) || textField(card.text, "Exterior(?: Color)?"),
    interiorColor: attribute(card, ["data-interior-color", "interiorcolor", "data-displayintcolor"]) || textField(card.text, "Interior(?: Color)?"),
    price: attribute(card, ["data-price", "price"]) || card.text.match(/\$[\d,.]+/)?.[0] || "",
    bodyStyle: attribute(card, ["data-body-style", "bodystyle"]),
    drivetrain: attribute(card, ["data-drivetrain", "drivetrain", "data-displaydrivetrain"]),
    engine: attribute(card, ["data-engine", "engine", "data-displayengine"]),
    transmission: attribute(card, ["data-transmission", "transmission", "data-displaytransmission"]),
    dealershipName: context.dealershipName,
    submittedUrl: context.submittedUrl,
    sourceUrl: card.href || context.sourceUrl,
    collectedAt: context.collectedAt,
    method: "generic-card",
  };
}

export class GenericListingAdapter implements InventoryAdapter {
  readonly id = "generic-listing-card";

  extract(snapshot: PageSnapshot, context: AdapterContext): AdapterExtraction {
    const candidates = snapshot.cards.map((card) => cardCandidate(card, context)).filter((candidate): candidate is VehicleCandidate => Boolean(candidate));
    return { adapter: this.id, method: "generic-card", candidates, warnings: candidates.length ? [] : ["No vehicle records were recognized in listing cards."] };
  }
}
