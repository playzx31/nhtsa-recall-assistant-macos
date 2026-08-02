import { useMemo, useState } from "react";
import { RotateCcw, Search, Trash2, TriangleAlert } from "lucide-react";
import type { InventoryJobSnapshot, InventoryVehicle } from "../shared/contracts";

interface Props {
  snapshot: InventoryJobSnapshot;
  busy: boolean;
  onIncluded(vin: string, included: boolean): void;
}

type SortKey = "vin" | "year" | "model" | "dealershipName";

export function ResultsReview({ snapshot, busy, onIncluded }: Props) {
  const [query, setQuery] = useState("");
  const [dealership, setDealership] = useState("all");
  const [warning, setWarning] = useState("all");
  const [sort, setSort] = useState<SortKey>("dealershipName");
  const dealerships = useMemo(() => [...new Set(snapshot.vehicles.map((vehicle) => vehicle.dealershipName))].sort(), [snapshot.vehicles]);
  const filtered = useMemo(() => snapshot.vehicles.filter((vehicle) => {
    const matchesQuery = !query || `${vehicle.vin} ${vehicle.year} ${vehicle.model} ${vehicle.trim} ${vehicle.dealershipName}`.toLowerCase().includes(query.toLowerCase());
    const matchesDealer = dealership === "all" || vehicle.dealershipName === dealership;
    const hasWarning = vehicle.warnings.length > 0 || vehicle.conflicts.length > 0;
    const matchesWarning = warning === "all" || (warning === "warning" ? hasWarning : !hasWarning);
    return matchesQuery && matchesDealer && matchesWarning;
  }).sort((a, b) => String(a[sort]).localeCompare(String(b[sort]), undefined, { numeric: true })), [snapshot.vehicles, query, dealership, warning, sort]);
  const page = filtered.slice(0, 500);
  return <section className="panel inventory-panel inventory-review-panel">
    <div className="section-heading"><div><span className="eyebrow">4 · Review</span><h2>Ford vehicle preview</h2></div><span className="inventory-count-badge ready">{snapshot.vehicles.filter((vehicle) => vehicle.included).length} included</span></div>
    <div className="inventory-panel-body">
      <div className="inventory-review-filters">
        <label><Search size={14} /><input placeholder="Search VIN, model, or dealership" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <select value={dealership} onChange={(event) => setDealership(event.target.value)}><option value="all">All dealerships</option>{dealerships.map((value) => <option key={value}>{value}</option>)}</select>
        <select value={warning} onChange={(event) => setWarning(event.target.value)}><option value="all">All warning states</option><option value="clean">No warnings</option><option value="warning">Warnings/conflicts</option></select>
      </div>
      <div className="inventory-table-wrap"><table className="inventory-table"><thead><tr><th>Use</th>{(["vin", "year", "model", "dealershipName"] as SortKey[]).map((key) => <th key={key}><button onClick={() => setSort(key)}>{key === "dealershipName" ? "Dealership" : key.toUpperCase()}</button></th>)}<th>Trim</th><th>Mileage</th><th>Condition</th><th>Source</th><th>Warnings</th><th>Action</th></tr></thead><tbody>
        {page.map((vehicle: InventoryVehicle) => <tr className={vehicle.included ? "" : "removed"} key={vehicle.vin}><td>{vehicle.included ? "Yes" : "No"}</td><td className="mono">{vehicle.vin}</td><td>{vehicle.year}</td><td>{vehicle.model}</td><td>{vehicle.dealershipName}</td><td>{vehicle.trim || "—"}</td><td>{vehicle.mileage || "—"}</td><td>{vehicle.condition}</td><td><span title={vehicle.sourceUrls.join("\n")}>{vehicle.method}</span></td><td>{vehicle.warnings.length || vehicle.conflicts.length ? <span className="inventory-warning-chip"><TriangleAlert size={12} /> Review</span> : "Clear"}</td><td><button className="inventory-row-action" disabled={busy} onClick={() => onIncluded(vehicle.vin, !vehicle.included)}>{vehicle.included ? <><Trash2 size={13} /> Remove</> : <><RotateCcw size={13} /> Restore</>}</button></td></tr>)}
        {!page.length && <tr><td colSpan={11}><div className="inventory-empty">No vehicles match the current filters.</div></td></tr>}
      </tbody></table></div>
      {filtered.length > 500 && <p className="inventory-inline-warning">Showing the first 500 matching vehicles. Narrow the filters to inspect additional rows.</p>}
      <details className="inventory-excluded"><summary>{snapshot.excluded.length} excluded or invalid listing{snapshot.excluded.length === 1 ? "" : "s"}</summary><div>{snapshot.excluded.slice(0, 500).map((item, index) => <p key={`${item.sourceUrl}-${index}`}><strong>{item.vinCandidate || "No VIN"}</strong><span>{item.dealershipName || item.submittedUrl} · {item.reason}</span></p>)}</div></details>
    </div>
  </section>;
}
