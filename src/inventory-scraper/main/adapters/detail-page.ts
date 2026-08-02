import type { VehicleCandidate } from "../../shared/contracts";
import type { AdapterContext, AdapterExtraction, InventoryAdapter, PageSnapshot } from "./types";

const VIN_PATTERN = /\b[A-HJ-NPR-Z0-9]{17}\b/i;

function labeledValue(text: string, label: string): string {
  const match = text.match(new RegExp(`\\b${label}\\s*[:#-]?\\s*(.+?)(?=\\s+\\b(?:VIN|Stock|Mileage|Miles|Engine|Transmission|Drive(?: Train)?|Color|Interior Color|Fuel|Price|Retail Price|Vehicle Options)\\b|$)`, "i"));
  return match?.[1]?.trim() ?? "";
}

function titleParts(snapshot: PageSnapshot): { year: string; model: string } | null {
  const match = snapshot.title.match(/\b((?:19|20)\d{2})\s+Ford\s+(.+?)(?=\s+(?:for sale|\||[-–—]\s)|$)/i);
  if (!match) return null;
  return { year: match[1], model: match[2].replace(/\s+in\s+[^|]+$/i, "").replace(/\s+/g, " ").trim() };
}

function detailCandidate(snapshot: PageSnapshot, context: AdapterContext): VehicleCandidate | null {
  const title = titleParts(snapshot);
  if (!title) return null;
  const labeledVin = snapshot.bodyText.match(/\bVIN\s*[:#-]?\s*([A-HJ-NPR-Z0-9]{17})\b/i)?.[1];
  const vin = labeledVin || snapshot.bodyText.match(VIN_PATTERN)?.[0] || snapshot.url.match(VIN_PATTERN)?.[0] || "";
  if (!vin) return null;
  const mileage = snapshot.bodyText.match(/(?:Mileage|Miles)\s*[:#-]?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(?:miles?|mi))?/i)?.[1]
    || snapshot.bodyText.match(/\b(\d[\d,]*(?:\.\d+)?)\s*(?:miles?|mi)\b/i)?.[1]
    || "";
  return {
    vin,
    year: title.year,
    make: "Ford",
    model: title.model,
    stockNumber: labeledValue(snapshot.bodyText, "Stock(?: Number| #)?"),
    condition: /\b(?:used|pre-owned|certified pre-owned)\b/i.test(`${snapshot.url} ${snapshot.bodyText.slice(0, 4_000)}`) ? "used" : "",
    mileage,
    exteriorColor: labeledValue(snapshot.bodyText, "(?:Exterior )?Color"),
    interiorColor: labeledValue(snapshot.bodyText, "Interior Color"),
    price: snapshot.bodyText.match(/\$[\d,.]+/)?.[0] || "",
    drivetrain: labeledValue(snapshot.bodyText, "Drive(?: Train)?"),
    engine: labeledValue(snapshot.bodyText, "Engine"),
    transmission: labeledValue(snapshot.bodyText, "Transmission"),
    dealershipName: context.dealershipName,
    submittedUrl: context.submittedUrl,
    sourceUrl: snapshot.url,
    collectedAt: context.collectedAt,
    method: "detail-page",
  };
}

export class DetailPageAdapter implements InventoryAdapter {
  readonly id = "vehicle-detail-page";

  extract(snapshot: PageSnapshot, context: AdapterContext): AdapterExtraction {
    const candidate = detailCandidate(snapshot, context);
    return { adapter: this.id, method: "detail-page", candidates: candidate ? [candidate] : [], warnings: [] };
  }
}
