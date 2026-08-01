import { normalizeVin, validateVin } from "../../shared/vin";
import type { ExcludedVehicle, InventoryMethod, InventoryVehicle, VehicleCandidate, VehicleCondition, VehicleConflict } from "./contracts";

const CURRENT_MAX_YEAR = new Date().getUTCFullYear() + 2;
const FIELD_LIMIT = 32_000;
const METHOD_PRIORITY: Record<InventoryMethod, number> = {
  "detail-page": 5,
  "public-json": 4,
  "json-ld": 3,
  "structured-data": 2,
  "generic-card": 1,
};

export function cleanText(value: unknown, limit = 2_000): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, Math.min(limit, FIELD_LIMIT));
}

export function safeSpreadsheetText(value: unknown): string {
  const cleaned = cleanText(value, FIELD_LIMIT);
  return /^[=+\-@]/.test(cleaned) ? `'${cleaned}` : cleaned;
}

export function normalizedFordMake(value: unknown): "Ford" | null {
  const make = cleanText(value, 100).toLowerCase().replace(/\s+/g, " ");
  return make === "ford" || make === "ford motor company" || make === "ford motor co." ? "Ford" : null;
}

function normalizedCondition(value: unknown): VehicleCondition {
  const condition = cleanText(value, 50).toLowerCase();
  if (/^(new|brand new)$/.test(condition)) return "new";
  if (/^(used|pre-owned|preowned|certified|cpo)$/.test(condition)) return "used";
  return "unknown";
}

function parsedYear(value: unknown): number | null {
  const match = cleanText(value, 20).match(/(?:19|20)\d{2}/);
  const year = match ? Number(match[0]) : NaN;
  return Number.isInteger(year) && year >= 1900 && year <= CURRENT_MAX_YEAR ? year : null;
}

function placeholderVin(vin: string): boolean {
  return /^(.)\1{16}$/.test(vin) || vin === "12345678901234567" || vin === "ABCDEFGHIJKLMNOPQ";
}

function exclusion(candidate: VehicleCandidate, reason: string): ExcludedVehicle {
  return {
    vinCandidate: cleanText(candidate.vin, 100),
    year: cleanText(candidate.year, 20),
    make: cleanText(candidate.make, 100),
    model: cleanText(candidate.model, 200),
    dealershipName: cleanText(candidate.dealershipName, 300),
    submittedUrl: candidate.submittedUrl,
    sourceUrl: candidate.sourceUrl,
    reason,
    collectedAt: candidate.collectedAt ?? new Date().toISOString(),
  };
}

export function validateVehicleCandidate(candidate: VehicleCandidate): { vehicle: InventoryVehicle; excluded?: never } | { vehicle?: never; excluded: ExcludedVehicle } {
  const vin = normalizeVin(candidate.vin);
  if (placeholderVin(vin)) return { excluded: exclusion(candidate, "The listing contains a placeholder VIN.") };
  const vinResult = validateVin(vin);
  if (!vinResult.valid) return { excluded: exclusion(candidate, vinResult.reason) };
  if (!normalizedFordMake(candidate.make)) return { excluded: exclusion(candidate, "The listing does not contain reliable Ford make evidence.") };
  const year = parsedYear(candidate.year);
  if (!year) return { excluded: exclusion(candidate, "A valid model year was not available.") };
  const model = cleanText(candidate.model, 200);
  if (!model) return { excluded: exclusion(candidate, "A model was not available.") };
  const collectedAt = candidate.collectedAt ?? new Date().toISOString();
  return {
    vehicle: {
      vin: vinResult.vin,
      year,
      make: "Ford",
      model,
      trim: cleanText(candidate.trim, 200),
      stockNumber: cleanText(candidate.stockNumber, 200),
      condition: normalizedCondition(candidate.condition),
      mileage: cleanText(candidate.mileage, 100),
      exteriorColor: cleanText(candidate.exteriorColor, 200),
      interiorColor: cleanText(candidate.interiorColor, 200),
      price: cleanText(candidate.price, 100),
      bodyStyle: cleanText(candidate.bodyStyle, 200),
      drivetrain: cleanText(candidate.drivetrain, 100),
      engine: cleanText(candidate.engine, 300),
      transmission: cleanText(candidate.transmission, 200),
      dealershipName: cleanText(candidate.dealershipName, 300),
      submittedUrl: candidate.submittedUrl,
      sourceUrl: candidate.sourceUrl,
      sourceUrls: [candidate.sourceUrl],
      collectedAt,
      method: candidate.method,
      confidence: METHOD_PRIORITY[candidate.method] >= 3 ? "high" : "medium",
      warnings: [],
      conflicts: [],
      included: true,
    },
  };
}

const MERGE_FIELDS = [
  "year", "model", "trim", "stockNumber", "condition", "mileage", "exteriorColor", "interiorColor",
  "price", "bodyStyle", "drivetrain", "engine", "transmission", "dealershipName",
] as const;

function recordScore(vehicle: InventoryVehicle): number {
  const populated = MERGE_FIELDS.filter((field) => cleanText(vehicle[field])).length;
  return populated * 10 + METHOD_PRIORITY[vehicle.method];
}

export function mergeDuplicateVehicles(existing: InventoryVehicle, incoming: InventoryVehicle): InventoryVehicle {
  if (existing.vin !== incoming.vin) throw new Error("Only records with the same normalized VIN can be merged.");
  const preferred = recordScore(incoming) > recordScore(existing) ? incoming : existing;
  const secondary = preferred === existing ? incoming : existing;
  const merged: InventoryVehicle = {
    ...preferred,
    sourceUrls: [...new Set([...existing.sourceUrls, ...incoming.sourceUrls])],
    warnings: [...new Set([...existing.warnings, ...incoming.warnings, "Duplicate listings were merged."])],
    conflicts: [...existing.conflicts, ...incoming.conflicts],
    included: existing.included && incoming.included,
  };
  for (const field of MERGE_FIELDS) {
    const kept = cleanText(merged[field]);
    const other = cleanText(secondary[field]);
    if (!kept && other) (merged[field] as string | number) = secondary[field] as never;
    else if (kept && other && kept.toLowerCase() !== other.toLowerCase()) {
      const conflict: VehicleConflict = {
        field,
        kept,
        rejected: other,
        keptSource: preferred.sourceUrl,
        rejectedSource: secondary.sourceUrl,
      };
      merged.conflicts.push(conflict);
    }
  }
  if (merged.conflicts.length) merged.warnings = [...new Set([...merged.warnings, "Conflicting listing details require review."])];
  return merged;
}

export function deduplicateVehicles(vehicles: InventoryVehicle[]): { vehicles: InventoryVehicle[]; duplicatesMerged: number } {
  const byVin = new Map<string, InventoryVehicle>();
  let duplicatesMerged = 0;
  for (const vehicle of vehicles) {
    const existing = byVin.get(vehicle.vin);
    if (!existing) byVin.set(vehicle.vin, vehicle);
    else {
      byVin.set(vehicle.vin, mergeDuplicateVehicles(existing, vehicle));
      duplicatesMerged += 1;
    }
  }
  return { vehicles: [...byVin.values()], duplicatesMerged };
}
