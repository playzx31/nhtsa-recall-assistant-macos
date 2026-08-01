import { FileSpreadsheet, FolderOpen, ShieldCheck, TriangleAlert } from "lucide-react";
import type { InventoryJobSnapshot, InventorySettings } from "../shared/contracts";

interface Props {
  snapshot: InventoryJobSnapshot;
  settings: InventorySettings;
  busy: boolean;
  onFileName(value: string): void;
  onExport(): void;
  onOpen(kind: "workbook" | "folder" | "report"): void;
}

export function ExportPanel({ snapshot, settings, busy, onFileName, onExport, onOpen }: Props) {
  const included = snapshot.vehicles.filter((vehicle) => vehicle.included);
  const dealerships = new Set(included.map((vehicle) => vehicle.dealershipName)).size;
  const running = snapshot.status === "running" || snapshot.status === "cancelling";
  return <section className="panel inventory-panel inventory-export-panel">
    <div className="section-heading"><div><span className="eyebrow">5 · Export</span><h2>Recall Tester workbook</h2></div><ShieldCheck size={18} /></div>
    <div className="inventory-panel-body">
      {snapshot.incomplete && <div className="inventory-export-warning"><TriangleAlert size={17} /><span>This batch has incomplete, blocked, cancelled, or warning results. The workbook will clearly retain that status in its Scrape Report.</span></div>}
      <div className="inventory-export-summary"><div><span>Vehicles</span><strong>{included.length}</strong></div><div><span>Dealerships</span><strong>{dealerships}</strong></div><div><span>Output folder</span><strong title={settings.outputDirectory}>{settings.outputDirectory || "Not selected"}</strong></div></div>
      <label className="field"><span>Workbook filename</span><input value={settings.outputFileName} onChange={(event) => onFileName(event.target.value)} /></label>
      <button className="button primary full large" disabled={busy || running || !included.length || !settings.outputDirectory} onClick={onExport}><FileSpreadsheet size={16} /> Export recall-ready workbook</button>
      <div className="inventory-button-row">
        <button className="button secondary" disabled={!snapshot.outputPath} onClick={() => onOpen("workbook")}><FileSpreadsheet size={14} /> Open workbook</button>
        <button className="button secondary" disabled={!settings.outputDirectory} onClick={() => onOpen("folder")}><FolderOpen size={14} /> Open folder</button>
        <button className="button secondary" disabled={!snapshot.reportPath} onClick={() => onOpen("report")}><TriangleAlert size={14} /> Diagnostic report</button>
      </div>
    </div>
  </section>;
}
