import { FileUp, ListChecks, RotateCcw, Trash2 } from "lucide-react";
import type { WebsiteValidationResult } from "../shared/contracts";

interface Props {
  raw: string;
  validation: WebsiteValidationResult | null;
  disabled: boolean;
  onChange(value: string): void;
  onValidate(): void;
  onImport(): void;
  onClear(): void;
  onRemove(originalUrl: string): void;
}

export function WebsiteInput({ raw, validation, disabled, onChange, onValidate, onImport, onClear, onRemove }: Props) {
  return <section className="panel inventory-panel inventory-input-panel">
    <div className="section-heading"><div><span className="eyebrow">1 · Add websites</span><h2>Dealership website list</h2></div><span className={`inventory-count-badge ${validation?.accepted.length ? "ready" : ""}`}>{validation?.accepted.length ?? 0} ready</span></div>
    <div className="inventory-panel-body">
      <label className="inventory-textarea-label"><span>Paste one dealership website per line</span><textarea value={raw} disabled={disabled} placeholder={"https://exampleford.com/\nhttps://anotherdealer.com/inventory"} onChange={(event) => onChange(event.target.value)} /></label>
      <div className="inventory-button-row">
        <button className="button primary" disabled={disabled || !raw.trim()} onClick={onValidate}><ListChecks size={15} /> Validate websites</button>
        <button className="button secondary" disabled={disabled} onClick={onImport}><FileUp size={15} /> Import TXT, CSV, or XLSX</button>
        <button className="button secondary" disabled={disabled || (!raw && !validation)} onClick={onClear}><RotateCcw size={15} /> Clear list</button>
      </div>
      {validation && <div className="inventory-validation-results">
        {validation.accepted.map((site) => <div className="inventory-url-row accepted" key={site.id}><div><strong>{site.normalizedUrl}</strong><span>{site.domainDuplicate ? "Same domain appears more than once" : "Public HTTP/HTTPS address accepted"}</span></div><button title="Remove website" disabled={disabled} onClick={() => onRemove(site.originalUrl)}><Trash2 size={14} /></button></div>)}
        {validation.rejected.map((site, index) => <div className="inventory-url-row rejected" key={`${site.originalUrl}-${index}`}><div><strong>{site.originalUrl || "Blank entry"}</strong><span>{site.reason}</span></div></div>)}
        {validation.rejected.length > 0 && validation.accepted.length > 0 && <p className="inventory-inline-warning">{validation.rejected.length} rejected entr{validation.rejected.length === 1 ? "y will" : "ies will"} be skipped. The {validation.accepted.length} validated website{validation.accepted.length === 1 ? " is" : "s are"} ready to start.</p>}
        {validation.duplicateUrls.length > 0 && <p className="inventory-inline-warning">{validation.duplicateUrls.length} exact duplicate URL{validation.duplicateUrls.length === 1 ? " was" : "s were"} removed.</p>}
      </div>}
    </div>
  </section>;
}
