import type { InventoryMethod, VehicleCandidate } from "../../shared/contracts";

export interface PageAnchorSnapshot {
  href: string;
  text: string;
  rel: string;
}

export interface PageCardSnapshot {
  text: string;
  href: string;
  attributes: Record<string, string>;
}

export interface PageSnapshot {
  url: string;
  title: string;
  canonicalUrl: string;
  meta: Record<string, string>;
  anchors: PageAnchorSnapshot[];
  cards: PageCardSnapshot[];
  buttons: Array<{ text: string; disabled: boolean }>;
  jsonLd: unknown[];
  inlineJson: unknown[];
  publicJson: unknown[];
  bodyText: string;
}

export interface AdapterContext {
  submittedUrl: string;
  sourceUrl: string;
  dealershipName: string;
  collectedAt: string;
}

export interface AdapterExtraction {
  adapter: string;
  method: InventoryMethod;
  candidates: VehicleCandidate[];
  warnings: string[];
}

export interface InventoryAdapter {
  readonly id: string;
  extract(snapshot: PageSnapshot, context: AdapterContext): AdapterExtraction;
}
