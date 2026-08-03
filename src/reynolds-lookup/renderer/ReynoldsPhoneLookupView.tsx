import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, FileSpreadsheet, FolderOpen, Info, Link2, Pause, Phone, Play, ShieldCheck, Square, Target } from "lucide-react";
import type { ReynoldsJobSnapshot, ReynoldsSettings, ReynoldsWorkbookInspection } from "../shared/contracts";
import "./reynolds-lookup.css";

const DEFAULT_SETTINGS: ReynoldsSettings = {
  outputDirectory: "", sheetName: "", overwriteExisting: false, pollIntervalMs: 650, resultTimeoutMs: 30_000,
  stableConfirmations: 3, maximumVinEntryRetries: 2, minimumOcrConfidence: 80, multipleResultsPolicy: "first-confident",
};
const EMPTY_SNAPSHOT: ReynoldsJobSnapshot = {
  status: "idle", workflowState: "IDLE", updatedAt: new Date().toISOString(), searchTriggerCount: 0, ocrStatus: "idle",
  counts: { totalRows: 0, eligible: 0, processed: 0, phonesFound: 0, noRecords: 0, foundWithoutPhone: 0, multipleResults: 0, skippedExisting: 0, blankVins: 0, invalidVins: 0, needsReview: 0, errors: 0, remaining: 0 },
  logs: [], canResume: false, connection: { supported: navigator.userAgent.includes("Mac"), connected: false, message: "Open Reynolds on Search Customers and Vehicles. Connection is automatic." },
};

function parentDirectory(value: string): string { return value.replace(/[\\/][^\\/]+$/, ""); }
function Metric({ label, value }: { label: string; value: number | string }) { return <div className="reynolds-metric"><span>{label}</span><strong>{value}</strong></div>; }

export function ReynoldsPhoneLookupView() {
  const [settings, setSettings] = useState<ReynoldsSettings>(DEFAULT_SETTINGS);
  const [snapshot, setSnapshot] = useState<ReynoldsJobSnapshot>(EMPTY_SNAPSHOT);
  const [inspection, setInspection] = useState<ReynoldsWorkbookInspection | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const unsubscribe = window.reynoldsLookup.onSnapshot(setSnapshot);
    void window.reynoldsLookup.getInitialState().then((initial) => { setSettings(initial.settings); setSnapshot(initial.snapshot); if (initial.workbook) setInspection(initial.workbook); }).catch((error) => setMessage(String(error)));
    return unsubscribe;
  }, []);

  const sheet = useMemo(() => inspection?.sheets.find((item) => item.name === settings.sheetName), [inspection, settings.sheetName]);
  const active = snapshot.status === "running" || snapshot.status === "stopping";
  const setupReady = Boolean(snapshot.connection.supported && inspection && sheet?.mapping && settings.outputDirectory && (!sheet.existingPhones || settings.overwriteExisting));
  const progress = snapshot.counts.eligible ? Math.round(((snapshot.counts.eligible - snapshot.counts.remaining) / snapshot.counts.eligible) * 100) : 0;

  async function perform<T>(operation: () => Promise<T>, onSuccess?: (value: T) => void) {
    setBusy(true); setMessage("");
    try { const value = await operation(); onSuccess?.(value); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function persist(next: ReynoldsSettings) {
    setSettings(next);
    const saved = await window.reynoldsLookup.saveSettings(next);
    setSettings(saved);
  }

  async function selectWorkbook() {
    await perform(() => window.reynoldsLookup.selectWorkbook(), (selected) => {
      if (!selected) return;
      setInspection(selected);
      const valid = selected.sheets.find((item) => item.mapping);
      const next = { ...settings, sheetName: valid?.name ?? selected.sheets[0]?.name ?? "", outputDirectory: settings.outputDirectory || parentDirectory(selected.path), overwriteExisting: false };
      void persist(next).catch((error) => setMessage(String(error)));
    });
  }

  async function selectOutput() {
    await perform(() => window.reynoldsLookup.selectOutputDirectory(settings.outputDirectory), (selected) => {
      if (selected) void persist({ ...settings, outputDirectory: selected }).catch((error) => setMessage(String(error)));
    });
  }

  async function start(mode: "one" | "five" | "full") {
    if (!inspection || !sheet?.mapping) return;
    if (mode === "full" && !window.confirm("Start the full Reynolds phone run? Do not use the mouse or keyboard until the run pauses or stops.")) return;
    await perform(() => window.reynoldsLookup.start({ workbookPath: inspection.path, sheetName: sheet.name, outputDirectory: settings.outputDirectory, mode, overwriteExisting: settings.overwriteExisting }), setSnapshot);
  }

  return <main className="reynolds-dashboard">
    {!snapshot.connection.supported && <div className="reynolds-windows-only"><AlertTriangle size={20} /><div><strong>macOS is required</strong><span>This separate edition interacts with an existing Reynolds ERA-IGNITE window on a Mac. Recall Tester and Inventory Scraper are unaffected.</span></div></div>}
    {message && <div className="inline-message reynolds-message"><Info size={16} /><span>{message}</span><button onClick={() => setMessage("")}>Dismiss</button></div>}
    {snapshot.attentionMessage && <div className="reynolds-attention"><AlertTriangle size={19} /><div><strong>Reynolds needs attention</strong><span>{snapshot.attentionMessage}</span></div>{snapshot.canResume && <button className="button warning" disabled={busy} onClick={() => void perform(() => window.reynoldsLookup.resume(), setSnapshot)}><Play size={14} /> Resume remaining rows</button>}</div>}

    <section className="panel reynolds-panel reynolds-connect-panel">
      <div className="section-heading"><div><span className="eyebrow">1 · Automatic connection</span><h2>Authorized Reynolds screen</h2></div><Target size={18} /></div>
      <div className="reynolds-panel-body">
        <div className={`reynolds-connection ${snapshot.connection.connected ? "connected" : ""}`}><div className="reynolds-connection-icon">{snapshot.connection.connected ? <CheckCircle2 size={20} /> : <Link2 size={20} />}</div><div><strong>{snapshot.connection.connected ? "ERA-IGNITE window found" : "Waiting for Reynolds"}</strong><span>{snapshot.connection.message}</span>{snapshot.connection.windowTitle && <small>{snapshot.connection.windowTitle}</small>}</div></div>
        <div className="reynolds-action-row"><button className="button secondary" disabled={busy || active || !snapshot.connection.supported} onClick={() => void perform(() => window.reynoldsLookup.testConnection(), (connection) => setSnapshot((current) => ({ ...current, connection })))}><Link2 size={14} /> Connect Now Automatically</button></div>
        <div className={`reynolds-auto-detection ${snapshot.connection.layoutReady ? "ready" : ""}`}><Target size={17} /><div><strong>{snapshot.connection.layoutReady ? "VIN field and Phone column located" : "No point calibration required"}</strong><span>The app finds the page, VIN input, results grid, and Phone column itself. It checks them again before every run.</span></div>{snapshot.connection.locator && <small>{snapshot.connection.locator === "accessibility" ? "macOS Accessibility" : "Local visual anchors"}</small>}</div>
      </div>
    </section>

    <section className="panel reynolds-panel reynolds-workbook-panel">
      <div className="section-heading"><div><span className="eyebrow">2 · Workbook</span><h2>VIN and phone columns</h2></div><FileSpreadsheet size={18} /></div>
      <div className="reynolds-panel-body">
        <button className="reynolds-file-picker" disabled={busy || active} onClick={() => void selectWorkbook()}><FileSpreadsheet size={21} /><span><small>Source workbook</small><strong>{inspection?.fileName ?? "Select .xlsx workbook"}</strong><em>{inspection?.path ?? "The original file will remain untouched"}</em></span></button>
        <div className="reynolds-fields"><label><span>Worksheet</span><select disabled={!inspection || active} value={settings.sheetName} onChange={(event) => void persist({ ...settings, sheetName: event.target.value, overwriteExisting: false })}>{!inspection && <option>No workbook selected</option>}{inspection?.sheets.map((item) => <option key={item.name} value={item.name}>{item.name}{item.mapping ? "" : " — headers missing"}</option>)}</select></label><label><span>Output folder</span><button disabled={active} onClick={() => void selectOutput()}><FolderOpen size={14} />{settings.outputDirectory || "Choose folder"}</button></label></div>
        <div className={`reynolds-mapping ${sheet?.mapping ? "ready" : ""}`}>{sheet?.mapping ? <><div><small>Read VIN from</small><strong>{sheet.headerLabels.vin}</strong></div><div><small>Write phone to</small><strong>{sheet.headerLabels.phoneNumber}</strong></div></> : <span>{sheet?.error ?? "Required headers: VIN and PHONE NUMBER"}</span>}</div>
        {sheet?.mapping && <div className="reynolds-workbook-facts"><span>{sheet.totalRows} VIN rows</span><span>{sheet.eligibleRows} empty phone cells</span><span>{sheet.invalidVins} invalid VINs</span><span>{sheet.existingPhones} existing phones</span></div>}
        {Boolean(sheet?.existingPhones) && <label className="reynolds-overwrite"><input type="checkbox" checked={settings.overwriteExisting} disabled={active} onChange={(event) => void persist({ ...settings, overwriteExisting: event.target.checked })} /><span><strong>Allow overwrite for existing PHONE NUMBER cells</strong><small>Leave this off to preserve every nonblank phone cell.</small></span></label>}
      </div>
    </section>

    <section className="panel reynolds-panel reynolds-run-panel">
      <div className="section-heading"><div><span className="eyebrow">3 · Safe run</span><h2>One VIN at a time</h2></div><ShieldCheck size={18} /></div>
      <div className="reynolds-panel-body">
        <div className="reynolds-no-input"><ShieldCheck size={18} /><div><strong>Do not use the mouse or keyboard while Reynolds automation is active.</strong><span>The app will pause if Reynolds loses focus. Search is activated once in the normal workflow and result rows are never clicked.</span></div></div>
        <div className="reynolds-run-buttons"><button className="button primary" disabled={!setupReady || busy || active} onClick={() => void start("one")}><Play size={14} /> Test One VIN</button><button className="button secondary" disabled={!setupReady || busy || active} onClick={() => void start("five")}><Play size={14} /> Test First Five</button><button className="button secondary" disabled={!setupReady || busy || active} onClick={() => void start("full")}><FileSpreadsheet size={14} /> Start Full Run</button></div>
        {!setupReady && <p className="reynolds-hint">Open Search Customers and Vehicles, then select a valid workbook and output folder. Starting a test connects automatically.</p>}
      </div>
    </section>

    <section className="panel reynolds-panel reynolds-progress-panel">
      <div className="section-heading"><div><span className="eyebrow">Live progress</span><h2>{snapshot.currentVin ? `Row ${snapshot.currentRow} · ${snapshot.currentVin}` : "Ready for a protected run"}</h2></div><span className={`reynolds-state ${snapshot.status}`}>{snapshot.workflowState}</span></div>
      <div className="reynolds-panel-body">
        <div className="reynolds-progress"><div><span style={{ width: `${progress}%` }} /></div><strong>{progress}%</strong></div>
        <div className="reynolds-live-strip"><span>Search count <strong>{snapshot.searchTriggerCount}/2 max</strong></span><span>OCR <strong>{snapshot.ocrStatus}</strong></span><span>Last result <strong>{snapshot.lastCompletedResult ?? "None yet"}</strong></span></div>
        <div className="reynolds-metrics"><Metric label="Eligible" value={snapshot.counts.eligible} /><Metric label="Processed" value={snapshot.counts.processed} /><Metric label="Phones found" value={snapshot.counts.phonesFound} /><Metric label="No records" value={snapshot.counts.noRecords} /><Metric label="No phone" value={snapshot.counts.foundWithoutPhone} /><Metric label="Multiple" value={snapshot.counts.multipleResults} /><Metric label="Skipped existing" value={snapshot.counts.skippedExisting} /><Metric label="Invalid VINs" value={snapshot.counts.invalidVins} /><Metric label="Needs review" value={snapshot.counts.needsReview} /><Metric label="Remaining" value={snapshot.counts.remaining} /></div>
        <div className="reynolds-control-row"><button className="button secondary" disabled={snapshot.status !== "running" || busy} onClick={() => void perform(() => window.reynoldsLookup.pause(), setSnapshot)}><Pause size={14} /> Pause</button><button className="button secondary" disabled={!snapshot.canResume || busy} onClick={() => void perform(() => window.reynoldsLookup.resume(), setSnapshot)}><Play size={14} /> Resume</button><button className="button danger" disabled={!active && snapshot.status !== "paused" && snapshot.status !== "needs-attention" || busy} onClick={() => void perform(() => window.reynoldsLookup.stop(), setSnapshot)}><Square size={13} /> Stop Safely</button></div>
      </div>
    </section>

    <section className="panel reynolds-panel reynolds-log-panel">
      <div className="section-heading"><div><span className="eyebrow">Private audit trail</span><h2>Activity</h2></div><Clock3 size={18} /></div>
      <div className="reynolds-log">{!snapshot.logs.length && <div className="reynolds-empty-log"><Clock3 size={22} />No Reynolds activity yet.</div>}{[...snapshot.logs].reverse().map((entry) => <details key={entry.id} className={entry.level}><summary><time>{new Date(entry.timestamp).toLocaleTimeString()}</time><strong>{entry.message}</strong></summary>{entry.details && <p>{entry.details}</p>}</details>)}</div>
      <div className="reynolds-output-actions"><button className="button secondary" disabled={!snapshot.outputPath} onClick={() => void window.reynoldsLookup.openOutput("workbook")}><FileSpreadsheet size={14} /> Open Output</button><button className="button secondary" disabled={!snapshot.outputDirectory} onClick={() => void window.reynoldsLookup.openOutput("folder")}><FolderOpen size={14} /> Open Folder</button><button className="button secondary" disabled={!snapshot.auditReportPath} onClick={() => void window.reynoldsLookup.openOutput("audit")}><AlertTriangle size={14} /> Audit Report</button></div>
    </section>
  </main>;
}
