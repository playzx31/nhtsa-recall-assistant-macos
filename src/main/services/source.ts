import type { RecallSourceAdapter } from "./browser";
import { NhtsaBrowserAdapter } from "./browser";

export type RecallSourceKind = "nhtsa-visible-browser";

export function createRecallSource(kind: RecallSourceKind, profilePath: string, diagnosticsPath: string): RecallSourceAdapter {
  switch (kind) {
    case "nhtsa-visible-browser": return new NhtsaBrowserAdapter(profilePath, diagnosticsPath);
    default: throw new Error(`Unsupported recall source: ${String(kind)}`);
  }
}
