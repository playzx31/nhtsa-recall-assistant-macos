import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, BellRing, Check, ChevronDown, CircleGauge, Clock3, ExternalLink, FileCheck2,
  FileSpreadsheet, FolderOpen, Info, MonitorUp, Pause, Play, RefreshCw, RotateCcw, SearchCheck,
  ShieldCheck, Square, TimerReset, TriangleAlert, Upload, Wifi, Phone,
} from "lucide-react";
import type { AppSettings, JobSnapshot, SheetInspection, WorkbookInspection } from "../shared/contracts";
import { InventoryScraperView } from "../inventory-scraper/renderer/InventoryScraperView";
import { ReynoldsPhoneLookupView } from "../reynolds-lookup/renderer/ReynoldsPhoneLookupView";

const EMPTY_SNAPSHOT: JobSnapshot = {
  status: "idle",
  workflowState: "Pending",
  updatedAt: new Date().toISOString(),
  counts: { total: 0, processed: 0, clear: 0, openRecall: 0, advanceNotice: 0, customerSatisfaction: 0, errors: 0, remaining: 0 },
  logs: [],
  canResumeInterrupted: false,
};

function displayPath(value: string): string { return value || "Choose where timestamped copies will be saved"; }
function parentDirectory(value: string): string { return value.replace(/[\\/][^\\/]+$/, ""); }
function time(value?: number): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  if (value < 60) return "< 1 min";
  const hours = Math.floor(value / 3600);
  const minutes = Math.ceil((value % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes} min`;
}
function clock(value: string): string { return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }

function Metric({ label, value, tone = "neutral" }: { label: string; value: number | string; tone?: string }) {
  return <div className={`metric ${tone}`}><span>{label}</span><strong>{value}</strong></div>;
}

export function App() {
  const [activeArea, setActiveArea] = useState<"recall" | "inventory" | "reynolds">("recall");
  const [settings, setSettings] = useState<AppSettings>({ outputDirectory: "", sheetName: "", recallSource: "nhtsa", testLimit: 1, pacing: { mode: "safe", delaySeconds: 15 } });
  const [snapshot, setSnapshot] = useState<JobSnapshot>(EMPTY_SNAPSHOT);
  const [inspection, setInspection] = useState<WorkbookInspection | null>(null);
  const [version, setVersion] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [overwriteExisting, setOverwriteExisting] = useState(false);

  useEffect(() => {
    const unsubscribe = window.recallAssistant.onSnapshot(setSnapshot);
    void window.recallAssistant.getInitialState().then(({ version: loadedVersion, settings: loaded, snapshot: initial }) => {
      setVersion(loadedVersion);
      setSettings(loaded);
      setSnapshot(initial);
    }).catch((error) => setMessage(String(error)));
    return unsubscribe;
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void window.recallAssistant.saveSettings(settings).catch(() => undefined), 300);
    return () => window.clearTimeout(timer);
  }, [settings]);

  const sheet = useMemo<SheetInspection | undefined>(() => inspection?.sheets.find((item) => item.name === settings.sheetName), [inspection, settings.sheetName]);
  const mappingReady = Boolean(sheet?.mapping) && (settings.recallSource === "nhtsa" || Boolean(sheet?.fordReady));
  const running = snapshot.status === "running" || snapshot.status === "stopping";
  const progress = snapshot.counts.total ? Math.round((snapshot.counts.processed / snapshot.counts.total) * 100) : 0;
  const conflicts = settings.recallSource === "ford" ? sheet?.existingFordResultCells ?? 0 : sheet?.existingRecallCells ?? 0;
  const ready = mappingReady && Boolean(settings.outputDirectory) && !running && (conflicts === 0 || overwriteExisting);

  async function selectWorkbook() {
    setBusy(true); setMessage("");
    try {
      const selected = await window.recallAssistant.selectWorkbook();
      if (!selected) return;
      setInspection(selected);
      const sourceReady = (item: SheetInspection) => Boolean(item.mapping) && (settings.recallSource === "nhtsa" || item.fordReady);
      const savedSheet = selected.sheets.find((item) => item.name === settings.sheetName && sourceReady(item));
      const firstValid = selected.sheets.find(sourceReady) ?? selected.sheets.find((item) => item.mapping);
      const sheetName = savedSheet?.name ?? firstValid?.name ?? selected.sheets[0]?.name ?? "";
      setSettings((current) => ({ ...current, sheetName, outputDirectory: current.outputDirectory || parentDirectory(selected.path) }));
      setOverwriteExisting(false);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function selectOutput() {
    const selected = await window.recallAssistant.selectOutputDirectory(settings.outputDirectory);
    if (selected) setSettings((current) => ({ ...current, outputDirectory: selected }));
  }

  async function start(runMode: "test" | "full") {
    if (!inspection || !sheet) return;
    const sourceName = settings.recallSource === "ford" ? "Ford" : "NHTSA";
    if (runMode === "full" && !window.confirm(`Start the full sequential ${sourceName} run? The assistant processes one VIN at a time and pauses safely for site controls or unexpected pages.`)) return;
    setBusy(true); setMessage("");
    try {
      const next = await window.recallAssistant.startJob({
        workbookPath: inspection.path,
        sheetName: sheet.name,
        outputDirectory: settings.outputDirectory,
        recallSource: settings.recallSource,
        runMode,
        testLimit: settings.testLimit,
        pacing: settings.pacing.mode === "safe" ? { mode: "safe", delaySeconds: 15 } : settings.pacing,
        overwriteExisting,
      });
      setSnapshot(next);
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function action(operation: () => Promise<JobSnapshot>) {
    setBusy(true); setMessage("");
    try { setSnapshot(await operation()); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function launchBrowser() {
    setBusy(true);
    const result = await window.recallAssistant.launchBrowser(settings.recallSource);
    setMessage(result.message);
    setBusy(false);
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark"><SearchCheck size={22} /></div>
          <div><strong>NHTSA Recall Assistant for Mac {version && <span className="version-badge">v{version}</span>}</strong><span>{activeArea === "recall" ? "Verified VIN workflow" : activeArea === "inventory" ? "Dealer inventory collection" : "Authorized Reynolds phone workflow"}</span></div>
        </div>
        {activeArea === "recall" ? <div className="header-state">
          <span className={`status-light ${running ? "active" : snapshot.status === "completed" ? "complete" : ""}`} />
          <div><small>Job status</small><strong>{snapshot.status === "needs-attention" ? "Needs attention" : snapshot.status.replace("-", " ")}</strong></div>
        </div> : <div className="header-state"><span className="status-light active" /><div><small>Active area</small><strong>{activeArea === "inventory" ? "Inventory Scraper" : "Reynolds Phone Lookup"}</strong></div></div>}
        <div className="trust-note"><ShieldCheck size={17} /><span>{activeArea === "recall" ? "Original workbook protected" : activeArea === "inventory" ? "Recall engine isolated" : "Local screen recognition only"}</span></div>
      </header>

      <nav className="app-mode-tabs" aria-label="Application areas">
        <button className={activeArea === "recall" ? "active" : ""} onClick={() => setActiveArea("recall")}><SearchCheck size={15} /> Recall Tester</button>
        <button data-app-area="inventory" className={activeArea === "inventory" ? "active" : ""} onClick={() => setActiveArea("inventory")}><Upload size={15} /> Inventory Scraper</button>
        <button data-app-area="reynolds" className={activeArea === "reynolds" ? "active" : ""} onClick={() => setActiveArea("reynolds")}><Phone size={15} /> Reynolds Phone Lookup</button>
      </nav>

      <div className={activeArea === "recall" ? "app-area-active" : "app-area-hidden"} aria-hidden={activeArea !== "recall"}>
      {(snapshot.attentionMessage || snapshot.canResumeInterrupted) && (
        <div className="attention-banner">
          <div className="attention-icon"><BellRing size={20} /></div>
          <div><strong>{snapshot.attentionMessage ? "Your attention is needed" : "Interrupted job found"}</strong><span>{snapshot.attentionMessage ?? "Resume from the first unfinished spreadsheet row. Completed clear rows are preserved in the journal."}</span></div>
          <button className="button warning" disabled={busy} onClick={() => void action(() => window.recallAssistant.resumeInterrupted())}><Play size={15} /> Resume safely</button>
        </div>
      )}
      {message && <div className="inline-message"><Info size={16} /><span>{message}</span><button onClick={() => setMessage("")}>Dismiss</button></div>}

      <main className="dashboard">
        <section className="panel setup-panel">
          <div className="section-heading">
            <div><span className="eyebrow">1 · Prepare</span><h1>Spreadsheet setup</h1></div>
            <span className={`readiness ${mappingReady ? "ready" : ""}`}>{mappingReady ? <Check size={14} /> : <Upload size={14} />}{mappingReady ? "Mapping verified" : "Select workbook"}</span>
          </div>
          <div className="setup-body">
            <button className="file-picker" onClick={() => void selectWorkbook()} disabled={busy || running}>
              <div className="file-icon"><FileSpreadsheet size={24} /></div>
              <div><small>Source workbook</small><strong>{inspection?.fileName ?? "Select Spreadsheet"}</strong><span>{inspection?.path ?? "Only formatted .xlsx workbooks are accepted"}</span></div>
              <Upload size={18} />
            </button>
            <div className="fields-grid">
              <label className="field"><span>Worksheet</span><select value={settings.sheetName} disabled={!inspection || running} onChange={(event) => { setSettings({ ...settings, sheetName: event.target.value }); setOverwriteExisting(false); }}>
                {!inspection && <option>No workbook selected</option>}
                {inspection?.sheets.map((item) => <option key={item.name} value={item.name}>{item.name}{item.mapping && (settings.recallSource === "nhtsa" || item.fordReady) ? "" : " — headers missing"}</option>)}
              </select></label>
              <label className="field output-field"><span>Output location</span><button className="path-button" onClick={() => void selectOutput()} disabled={running}><span>{displayPath(settings.outputDirectory)}</span><FolderOpen size={16} /></button></label>
            </div>

            <div className={`mapping-card ${mappingReady ? "verified" : ""}`}>
              <div className="mapping-title"><div><span className="eyebrow">Detected mapping</span><strong>{sheet?.name ?? "Waiting for a worksheet"}</strong></div>{mappingReady && <span><Check size={13} /> Case-insensitive headers verified</span>}</div>
              {mappingReady && sheet?.mapping ? <div className={`mapping-grid ${settings.recallSource === "ford" ? "four-columns" : ""}`}>
                <div><small>Read VIN from</small><strong>{sheet.headerLabels.vin}</strong></div>
                <div><small>Write open recalls to</small><strong>{sheet.headerLabels.recalls}</strong></div>
                <div><small>Write advance notices to</small><strong>{sheet.headerLabels.advanceNotice}</strong></div>
                {settings.recallSource === "ford" && <div><small>Write customer satisfaction to</small><strong>{sheet.headerLabels.customerSatisfaction}</strong></div>}
              </div> : <div className="empty-mapping"><TriangleAlert size={18} /><span>{settings.recallSource === "ford" ? sheet?.fordError ?? sheet?.error ?? "Select an .xlsx workbook with VIN, Recalls, Advance Notice, and Customer Satisfaction." : sheet?.error ?? "Select an .xlsx workbook to detect the required columns."}</span></div>}
            </div>

            {sheet?.mapping && <div className="workbook-facts">
              <span><FileCheck2 size={15} /><strong>{sheet.dataRows}</strong> VIN rows</span>
              <span className={sheet.invalidVins ? "danger-text" : ""}><AlertTriangle size={15} /><strong>{sheet.invalidVins}</strong> invalid</span>
              <span className={conflicts ? "warning-text" : ""}><RefreshCw size={15} /><strong>{conflicts}</strong> prefilled rows</span>
            </div>}
            {conflicts > 0 && <label className="consent"><input type="checkbox" checked={overwriteExisting} onChange={(event) => setOverwriteExisting(event.target.checked)} /><span><strong>Allow overwrite for {conflicts} prefilled row{conflicts === 1 ? "" : "s"}</strong><small>I reviewed the selected sheet and explicitly permit replacing existing {settings.recallSource === "ford" ? "recall, advance-notice, and customer-satisfaction" : "recall and advance-notice"} cells.</small></span></label>}
          </div>
        </section>

        <aside className="side-stack">
          <section className="panel browser-panel">
            <div className="section-heading compact"><div><span className="eyebrow">2 · Connect</span><h2>Visible browser</h2></div><MonitorUp size={18} /></div>
            <div className="browser-status"><div className="chrome-logo">C</div><div><strong>Dedicated Google Chrome profile</strong><span>{settings.recallSource === "ford" ? "Ford" : "NHTSA"} stays visible and separate from your normal browsing.</span></div></div>
            <button className="button secondary full" disabled={busy} onClick={() => void launchBrowser()}><ExternalLink size={15} /> Launch / Reconnect Browser</button>
            <div className="safety-line"><Wifi size={14} /><span>No headless mode · no parallel searches</span></div>
          </section>

          <section className="panel run-panel">
            <div className="section-heading compact"><div><span className="eyebrow">3 · Run</span><h2>Mode & pacing</h2></div><CircleGauge size={18} /></div>
            <div className="run-body">
              <label className="field"><span>Recall Source</span><select value={settings.recallSource} disabled={running} onChange={(event) => { setSettings({ ...settings, recallSource: event.target.value as "nhtsa" | "ford" }); setOverwriteExisting(false); }}>
                <option value="nhtsa">NHTSA</option>
                <option value="ford">Ford VIN Lookup</option>
              </select></label>
              <label className="field"><span>Test Mode limit</span><select value={settings.testLimit} disabled={running} onChange={(event) => setSettings({ ...settings, testLimit: Number(event.target.value) as 1 | 2 | 5 | 10 })}>{[1,2,5,10].map((count) => <option key={count} value={count}>First {count} VIN{count === 1 ? "" : "s"}</option>)}</select></label>
              <div className="pacing-choice"><span>Pacing</span><div><button className={settings.pacing.mode === "safe" ? "selected" : ""} onClick={() => setSettings({ ...settings, pacing: { mode: "safe", delaySeconds: 15 } })} disabled={running}><ShieldCheck size={14} /> Safe · 15s</button><button className={settings.pacing.mode === "custom" ? "selected" : ""} onClick={() => setSettings({ ...settings, pacing: { mode: "custom", delaySeconds: Math.max(15, settings.pacing.delaySeconds) } })} disabled={running}><TimerReset size={14} /> Custom</button></div></div>
              {settings.pacing.mode === "custom" && <label className="field"><span>Seconds between searches (5–300)</span><input type="number" min={5} max={300} value={settings.pacing.delaySeconds} disabled={running} onChange={(event) => setSettings({ ...settings, pacing: { mode: "custom", delaySeconds: Math.min(300, Math.max(5, Number(event.target.value))) } })} /></label>}
              <button className="button primary full large" disabled={!ready || busy} onClick={() => void start("test")}><Play size={16} /> Start Test Mode</button>
              <button className="button secondary full" disabled={!ready || busy} onClick={() => void start("full")}><FileSpreadsheet size={15} /> Start Full Run</button>
              {!ready && <p className="run-hint">Verify the workbook mapping and output location before starting.</p>}
            </div>
          </section>
        </aside>

        <section className="panel progress-panel">
          <div className="section-heading progress-heading">
            <div><span className="eyebrow">Live progress</span><h2>{snapshot.currentVin ? `Row ${snapshot.currentRow} · ${snapshot.currentVin}` : "Ready for a verified run"}</h2></div>
            <span className={`workflow-pill ${snapshot.status}`}>{snapshot.workflowState}</span>
          </div>
          <div className="progress-body">
            <div className="progress-top"><div className="progress-track"><span style={{ width: `${progress}%` }} /></div><strong>{progress}%</strong></div>
            <div className="metrics-grid">
              <Metric label="Processed" value={snapshot.counts.processed} tone="accent" />
              <Metric label="Confirmed clear" value={snapshot.counts.clear} tone="success" />
              <Metric label="Open recall VINs" value={snapshot.counts.openRecall} tone="cyan" />
              <Metric label="Advance notice VINs" value={snapshot.counts.advanceNotice} tone="warning" />
              <Metric label="Customer satisfaction VINs" value={snapshot.counts.customerSatisfaction} tone="accent" />
              <Metric label="Errors" value={snapshot.counts.errors} tone="danger" />
              <Metric label="Remaining" value={snapshot.counts.remaining} />
              <Metric label="ETA" value={time(snapshot.estimatedSecondsRemaining)} />
            </div>
            <div className="last-result"><Check size={16} /><div><small>Last verified result</small><strong>{snapshot.lastVerifiedResult ?? "No verified VIN saved yet"}</strong></div></div>
            <div className="control-row">
              <button className="button secondary" disabled={snapshot.status !== "running" || busy} onClick={() => void action(() => window.recallAssistant.pause())}><Pause size={15} /> Pause</button>
              <button className="button secondary" disabled={!snapshot.canResumeInterrupted || busy} onClick={() => void action(() => window.recallAssistant.resume())}><Play size={15} /> Resume</button>
              <button className="button danger" disabled={snapshot.status !== "running" || busy} onClick={() => void action(() => window.recallAssistant.stopAfterCurrent())}><Square size={14} /> Stop After Current</button>
              <button className="button secondary" disabled={!snapshot.counts.errors || running || busy} onClick={() => void action(() => window.recallAssistant.retryErrors())}><RotateCcw size={15} /> Retry Errors</button>
            </div>
          </div>
        </section>

        <section className="panel activity-panel">
          <div className="section-heading"><div><span className="eyebrow">Audit trail</span><h2>Activity</h2></div><span className="log-count">{snapshot.logs.length} events</span></div>
          <div className="activity-log">
            {!snapshot.logs.length && <div className="empty-log"><Clock3 size={25} /><strong>No activity yet</strong><span>Verified saves, retries, and safety pauses will appear here.</span></div>}
            {[...snapshot.logs].reverse().map((entry) => <details className={`log-row ${entry.level}`} key={entry.id}><summary><span className="log-dot" /><time>{clock(entry.timestamp)}</time><strong>{entry.message}</strong>{entry.details && <ChevronDown size={14} />}</summary>{entry.details && <p>{entry.details}</p>}</details>)}
          </div>
          <div className="output-actions">
            <button className="button secondary" disabled={!snapshot.outputPath} onClick={() => void window.recallAssistant.openPath("output")}><FileSpreadsheet size={15} /> Open Output File</button>
            <button className="button secondary" disabled={!snapshot.outputDirectory} onClick={() => void window.recallAssistant.openPath("folder")}><FolderOpen size={15} /> Open Output Folder</button>
            <button className="button secondary" disabled={!snapshot.errorReportPath} onClick={() => void window.recallAssistant.openPath("errors")}><AlertTriangle size={15} /> Error Report</button>
          </div>
        </section>
      </main>

      <footer><ShieldCheck size={15} /><span>Official consumer lookup · one VIN at a time · site controls respected · CAPTCHA is never bypassed</span><span>{settings.recallSource === "ford" ? "Ford" : "NHTSA"} site availability can interrupt large runs.</span></footer>
      </div>
      <div className={activeArea === "inventory" ? "app-area-active" : "app-area-hidden"} aria-hidden={activeArea !== "inventory"}><InventoryScraperView /></div>
      <div className={activeArea === "reynolds" ? "app-area-active" : "app-area-hidden"} aria-hidden={activeArea !== "reynolds"}><ReynoldsPhoneLookupView /></div>
    </div>
  );
}
