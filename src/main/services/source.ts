import type { RecallSourceAdapter } from "./browser";
import { NhtsaBrowserAdapter } from "./browser";
import { FordBrowserAdapter } from "./ford-browser";
import type { RecallSourceKind } from "../../shared/contracts";

export function createRecallSource(kind: RecallSourceKind, profilePath: string, diagnosticsPath: string): RecallSourceAdapter {
  switch (kind) {
    case "nhtsa": return new NhtsaBrowserAdapter(profilePath, diagnosticsPath);
    case "ford": return new FordBrowserAdapter(profilePath, diagnosticsPath);
    default: throw new Error(`Unsupported recall source: ${String(kind)}`);
  }
}
