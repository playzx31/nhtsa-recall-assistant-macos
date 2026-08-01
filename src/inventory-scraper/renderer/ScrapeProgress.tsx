import { Ban, CheckCircle2, Clock3, Play, RefreshCw, Square, TriangleAlert } from "lucide-react";
import type { InventoryJobSnapshot } from "../shared/contracts";

interface Props {
  snapshot: InventoryJobSnapshot;
  busy: boolean;
  onCancel(): void;
  onResume(): void;
  onRetry(siteId: string): void;
}

const retryable = new Set(["access-blocked", "timed-out", "failed", "manual-review", "cancelled"]);

export function ScrapeProgress({ snapshot, busy, onCancel, onResume, onRetry }: Props) {
  const completed = snapshot.counts.websitesCompleted + snapshot.counts.websitesFailed;
  const progress = snapshot.counts.websitesTotal ? Math.round((completed / snapshot.counts.websitesTotal) * 100) : 0;
  const running = snapshot.status === "running" || snapshot.status === "cancelling";
  return <section className="panel inventory-panel inventory-progress-panel">
    <div className="section-heading"><div><span className="eyebrow">3 · Process</span><h2>{snapshot.currentDealership ? `Processing ${snapshot.currentDealership}` : "Batch progress"}</h2></div><span className={`inventory-job-pill ${snapshot.status}`}>{snapshot.status}</span></div>
    <div className="inventory-panel-body">
      <div className="inventory-progress-track"><span style={{ width: `${progress}%` }} /><strong>{progress}%</strong></div>
      <div className="inventory-metrics">
        <div><span>Websites complete</span><strong>{snapshot.counts.websitesCompleted}/{snapshot.counts.websitesTotal}</strong></div>
        <div><span>Warnings</span><strong>{snapshot.counts.websitesWarning}</strong></div>
        <div><span>Failed/review</span><strong>{snapshot.counts.websitesFailed}</strong></div>
        <div><span>Valid Ford VINs</span><strong>{snapshot.counts.validVins}</strong></div>
        <div><span>Duplicates merged</span><strong>{snapshot.counts.duplicatesMerged}</strong></div>
        <div><span>Excluded</span><strong>{snapshot.counts.excluded}</strong></div>
      </div>
      <div className="inventory-site-list">
        {snapshot.sites.length === 0 && <div className="inventory-empty"><Clock3 size={22} /><span>Website progress will appear after a scrape starts.</span></div>}
        {snapshot.sites.map((site) => <div className={`inventory-site-row ${site.status}`} key={site.id}>
          <div className="inventory-site-icon">{["complete", "no-ford-inventory"].includes(site.status) ? <CheckCircle2 size={16} /> : site.status === "complete-with-warnings" ? <TriangleAlert size={16} /> : retryable.has(site.status) ? <Ban size={16} /> : <RefreshCw size={16} />}</div>
          <div><strong>{site.dealershipName || site.submittedUrl}</strong><span>{site.status.replace(/-/g, " ")} · {site.pagesProcessed} pages · {site.validFordVins} valid Ford VINs</span>{site.error && <small>{site.error}</small>}{site.warnings.map((warning) => <small key={warning}>{warning}</small>)}</div>
          {retryable.has(site.status) && !running && <button className="button secondary" disabled={busy} onClick={() => onRetry(site.id)}><RefreshCw size={13} /> Retry</button>}
        </div>)}
      </div>
      <div className="inventory-button-row">
        <button className="button danger" disabled={!running || busy} onClick={onCancel}><Square size={14} /> Cancel safely</button>
        <button className="button warning" disabled={!snapshot.canResume || running || busy} onClick={onResume}><Play size={14} /> Resume incomplete job</button>
      </div>
    </div>
  </section>;
}
