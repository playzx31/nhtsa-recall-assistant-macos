import { useEffect, useState } from "react";
import { CircleGauge, FolderOpen, Info, Play, ShieldCheck } from "lucide-react";
import type { InventoryJobSnapshot, InventorySettings, WebsiteValidationResult } from "../shared/contracts";
import { ExportPanel } from "./ExportPanel";
import { ResultsReview } from "./ResultsReview";
import { ScrapeProgress } from "./ScrapeProgress";
import { WebsiteInput } from "./WebsiteInput";
import "./inventory-scraper.css";

const EMPTY: InventoryJobSnapshot = { status: "idle", updatedAt: new Date().toISOString(), sites: [], vehicles: [], excluded: [], counts: { websitesTotal: 0, websitesCompleted: 0, websitesWarning: 0, websitesFailed: 0, fordVehicles: 0, validVins: 0, duplicatesMerged: 0, excluded: 0 }, logs: [], incomplete: false, canResume: false };
const DEFAULT_SETTINGS: InventorySettings = { includeNew: true, includeUsed: true, maximumMinutesPerSite: 10, retryFailedSites: true, outputDirectory: "", outputFileName: "ford-dealer-inventory.xlsx" };

export function InventoryScraperView() {
  const [raw, setRaw] = useState("");
  const [validation, setValidation] = useState<WebsiteValidationResult | null>(null);
  const [settings, setSettings] = useState<InventorySettings>(DEFAULT_SETTINGS);
  const [snapshot, setSnapshot] = useState<InventoryJobSnapshot>(EMPTY);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const unsubscribe = window.inventoryScraper.onSnapshot(setSnapshot);
    void window.inventoryScraper.getInitialState().then((initial) => { setSettings(initial.settings); setSnapshot(initial.snapshot); }).catch((error) => setMessage(String(error)));
    return unsubscribe;
  }, []);

  const running = snapshot.status === "running" || snapshot.status === "cancelling";

  async function perform(operation: () => Promise<unknown>) {
    setBusy(true); setMessage("");
    try { await operation(); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function persist(next: InventorySettings) {
    setSettings(next);
    const { outputDirectory: _outputDirectory, ...renderer } = next;
    const saved = await window.inventoryScraper.updateSettings(renderer);
    setSettings(saved);
  }

  function changeRaw(value: string) { setRaw(value); setValidation(null); }

  async function validate() {
    await perform(async () => setValidation(await window.inventoryScraper.validateWebsites(raw.split(/\r?\n/))));
  }

  async function importWebsites() {
    await perform(async () => {
      const result = await window.inventoryScraper.importWebsites();
      if (!result) return;
      setValidation(result);
      setRaw(result.accepted.map((site) => site.originalUrl).join("\n"));
    });
  }

  function removeWebsite(originalUrl: string) {
    const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== originalUrl.trim());
    changeRaw(lines.join("\n"));
  }

  async function chooseOutput() {
    await perform(async () => {
      const outputDirectory = await window.inventoryScraper.selectOutputDirectory();
      if (outputDirectory) setSettings((current) => ({ ...current, outputDirectory }));
    });
  }

  async function start() {
    await perform(async () => {
      const checked = await window.inventoryScraper.validateWebsites(raw.split(/\r?\n/));
      setValidation(checked);
      if (!checked.accepted.length || checked.rejected.length) throw new Error("Correct the rejected website addresses before starting.");
      setSnapshot(await window.inventoryScraper.start({ websites: checked.accepted, options: { includeNew: settings.includeNew, includeUsed: settings.includeUsed, maximumMinutesPerSite: settings.maximumMinutesPerSite, retryFailedSites: settings.retryFailedSites } }));
    });
  }

  return <main className="inventory-dashboard">
    {message && <div className="inline-message inventory-message"><Info size={16} /><span>{message}</span><button onClick={() => setMessage("")}>Dismiss</button></div>}
    {snapshot.canResume && !running && <div className="inventory-resume-banner"><div><strong>Interrupted inventory job found</strong><span>Completed dealership results are safe in the separate scraper journal.</span></div><button className="button warning" disabled={busy} onClick={() => void perform(async () => setSnapshot(await window.inventoryScraper.resume()))}><Play size={15} /> Resume</button></div>}
    <WebsiteInput raw={raw} validation={validation} disabled={running || busy} onChange={changeRaw} onValidate={() => void validate()} onImport={() => void importWebsites()} onClear={() => { setRaw(""); setValidation(null); }} onRemove={removeWebsite} />
    <section className="panel inventory-panel inventory-config-panel">
      <div className="section-heading"><div><span className="eyebrow">2 · Configure</span><h2>Safe collection settings</h2></div><CircleGauge size={18} /></div>
      <div className="inventory-panel-body">
        <div className="inventory-option-grid">
          <label><input type="checkbox" checked={settings.includeNew} disabled={running} onChange={(event) => void persist({ ...settings, includeNew: event.target.checked })} /><span><strong>New inventory</strong><small>Include publicly listed new Ford vehicles</small></span></label>
          <label><input type="checkbox" checked={settings.includeUsed} disabled={running} onChange={(event) => void persist({ ...settings, includeUsed: event.target.checked })} /><span><strong>Used inventory</strong><small>Include publicly listed used Ford vehicles</small></span></label>
          <label><input type="checkbox" checked={settings.retryFailedSites} disabled={running} onChange={(event) => void persist({ ...settings, retryFailedSites: event.target.checked })} /><span><strong>One safe retry</strong><small>Retry temporary site failures once after a cooldown</small></span></label>
          <label className="inventory-time-limit"><span><strong>Time per website</strong><small>Maximum processing time</small></span><select value={settings.maximumMinutesPerSite} disabled={running} onChange={(event) => void persist({ ...settings, maximumMinutesPerSite: Number(event.target.value) })}>{[5,10,15,20,30].map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}</select></label>
        </div>
        <button className="inventory-output-picker" disabled={running || busy} onClick={() => void chooseOutput()}><FolderOpen size={16} /><span><small>Output folder</small><strong>{settings.outputDirectory || "Choose where scraper workbooks will be saved"}</strong></span></button>
        <div className="inventory-config-footer"><span><ShieldCheck size={14} /> One website at a time · no CAPTCHA bypass · incomplete sites are labeled</span><button className="button primary large" disabled={running || busy || !validation?.accepted.length || Boolean(validation?.rejected.length) || (!settings.includeNew && !settings.includeUsed)} onClick={() => void start()}><Play size={16} /> Start inventory scrape</button></div>
      </div>
    </section>
    <ScrapeProgress snapshot={snapshot} busy={busy} onCancel={() => void perform(async () => setSnapshot(await window.inventoryScraper.cancel()))} onResume={() => void perform(async () => setSnapshot(await window.inventoryScraper.resume()))} onRetry={(siteId) => void perform(async () => setSnapshot(await window.inventoryScraper.retrySite(siteId)))} />
    <ResultsReview snapshot={snapshot} busy={busy} onIncluded={(vin, included) => void perform(async () => setSnapshot(await window.inventoryScraper.setVehicleIncluded(vin, included)))} />
    <ExportPanel snapshot={snapshot} settings={settings} busy={busy} onFileName={(outputFileName) => setSettings({ ...settings, outputFileName })} onExport={() => void perform(async () => { await persist(settings); const result = await window.inventoryScraper.exportWorkbook(settings.outputFileName); setMessage(`${result.vehiclesExported} Ford vehicles exported successfully.`); })} onOpen={(kind) => void perform(async () => { const result = await window.inventoryScraper.openOutput(kind); if (!result.ok) throw new Error(result.message); })} />
  </main>;
}
