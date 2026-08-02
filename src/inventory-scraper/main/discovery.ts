import { sameDealershipHost } from "../shared/url-policy";
import type { PageSnapshot } from "./adapters/types";

const INVENTORY_PATTERN = /(?:inventory|vehicles?|cars?|shop|search|used|pre[- ]?owned|for[- ]?sale)/i;
const DETAIL_PATTERN = /(?:vehicle[-_/ ]?detail|vehicle[-_/ ]?details|\/viewdetails\/|\/vdp\/|\/auto\/|\/details\/used-|\/used\/ford\/(?:19|20)\d{2}-ford-|\/inventory\/details\/|\/inventory\/(?:used|new)[-\/](?:19|20)\d{2}-ford-[^/?#]+|\/used-[^/?#]*-[A-HJ-NPR-Z0-9]{17}(?:[/?#]|$))/i;
const USED_PATTERN = /(?:\bused\b|pre[- ]?owned|certified)/i;
const FORD_PATTERN = /\bford\b/i;
const BLOCKED_PATTERN = /(?:access denied|forbidden|automated requests|unusual traffic|verify you are human|captcha|temporarily blocked|security check)/i;
const FAILURE_PATTERN = /(?:something went wrong|technical difficulties|temporarily unavailable|troubleshooting|service unavailable)/i;

function unique(values: string[]): string[] { return [...new Set(values.filter(Boolean))]; }

export function dealershipNameFromSnapshot(snapshot: PageSnapshot): string {
  const candidate = snapshot.meta["og:site_name"] || snapshot.meta["application-name"] || snapshot.title.split(/[|–—-]/)[0] || new URL(snapshot.url).hostname;
  return candidate.replace(/\s+/g, " ").trim().slice(0, 300);
}

export function discoverInventoryLinks(snapshot: PageSnapshot, rootUrl: string): string[] {
  const ranked = snapshot.anchors.flatMap((anchor) => {
    const evidence = `${anchor.text} ${anchor.href}`;
    if (!sameDealershipHost(anchor.href, rootUrl) || DETAIL_PATTERN.test(anchor.href) || !INVENTORY_PATTERN.test(evidence) || /\bnew\b/i.test(evidence) && !USED_PATTERN.test(evidence)) return [];
    const score = (USED_PATTERN.test(evidence) ? 8 : 0) + (FORD_PATTERN.test(evidence) ? 6 : 0) + (/inventory/i.test(evidence) ? 3 : 0);
    return [{ href: anchor.href, score }];
  });
  return unique(ranked.sort((a, b) => b.score - a.score).map((item) => item.href)).slice(0, 12);
}

export function discoverDetailLinks(snapshot: PageSnapshot, rootUrl: string): string[] {
  const cardLinks = snapshot.cards.map((card) => card.href).filter((href) => sameDealershipHost(href, rootUrl));
  const anchorLinks = snapshot.anchors.filter((anchor) => sameDealershipHost(anchor.href, rootUrl) && DETAIL_PATTERN.test(anchor.href)).map((anchor) => anchor.href);
  return unique([...cardLinks, ...anchorLinks]).slice(0, 5_000);
}

export function discoverPaginationLinks(snapshot: PageSnapshot, rootUrl: string): string[] {
  return unique(snapshot.anchors.filter((anchor) => {
    if (!sameDealershipHost(anchor.href, rootUrl)) return false;
    return /^\s*(?:next|older|more|›|»|→)\s*$/i.test(anchor.text)
      || /[?&](?:page|pg|p|offset|start)=\d+/i.test(anchor.href)
      || /\/page\/\d+/i.test(anchor.href)
      || /\bnext\b/i.test(anchor.rel);
  }).map((anchor) => anchor.href)).slice(0, 500);
}

export function reportedInventoryCount(snapshot: PageSnapshot): number | undefined {
  const patterns = [
    /\bresults?\s*:\s*([\d,]+)\s+vehicles?\b/i,
    /\b([\d,]+)\s+(?:Ford\s+)?vehicles?\s+(?:found|available|in inventory|results?)\b/i,
    /\bshowing\s+\d+\s*[-–]\s*\d+\s+of\s+([\d,]+)\b/i,
    /\b([\d,]+)\s+results?\b/i,
  ];
  for (const pattern of patterns) {
    const match = snapshot.bodyText.match(pattern);
    if (match) return Number(match[1].replace(/,/g, ""));
  }
  return undefined;
}

export function isVehicleDetailUrl(url: string): boolean {
  return DETAIL_PATTERN.test(url);
}

export function isUsedFordInventoryPage(snapshot: PageSnapshot, url = snapshot.url): boolean {
  const headingEvidence = `${snapshot.title} ${snapshot.bodyText.slice(0, 4_000)}`;
  const urlEvidence = new URL(url).pathname + new URL(url).search;
  const inventoryUrl = /(?:inventory|used[-_/ ]?(?:vehicles?|cars?)|pre[-_/ ]?owned|searchinventory|searchused|newandusedcars|cars?[-_/ ]?for[-_/ ]?sale|ford[-_/ ]?for[-_/ ]?sale)/i.test(urlEvidence);
  const visibleResults = reportedInventoryCount(snapshot) !== undefined || snapshot.cards.some((card) => /\b(?:19|20)\d{2}\s+Ford\b/i.test(card.text));
  return (inventoryUrl && visibleResults) || /\bused\s+ford\s+inventory\b/i.test(headingEvidence);
}

export function isUsedFordScopeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const evidence = `${parsed.pathname} ${parsed.search}`;
    const explicitFordFilter = parsed.searchParams.get("make")?.toLowerCase() === "ford"
      || /\/view-inventory\/ford(?:\/|$)/i.test(parsed.pathname)
      || /\/(?:used-)?ford-(?:for-sale|inventory)(?:\/|$)/i.test(parsed.pathname)
      || /\/ford-for-sale(?:[-/]|$)/i.test(parsed.pathname);
    const usedSaleRoute = /(?:searchused|cars?[-_/ ]?for[-_/ ]?sale|ford[-_/ ]?for[-_/ ]?sale)/i.test(evidence);
    return !/(?:^|[\/_-])new(?:[\/_-]|$)/i.test(parsed.pathname) && FORD_PATTERN.test(evidence) && (USED_PATTERN.test(evidence) || explicitFordFilter || usedSaleRoute);
  } catch {
    return false;
  }
}

export function pageFailureKind(snapshot: PageSnapshot): "blocked" | "temporary" | null {
  const text = `${snapshot.title} ${snapshot.bodyText}`;
  if (BLOCKED_PATTERN.test(text)) return "blocked";
  if (FAILURE_PATTERN.test(text)) return "temporary";
  return null;
}

export function hasLoadMoreControl(snapshot: PageSnapshot): boolean {
  return snapshot.buttons.some((button) => !button.disabled && /^(?:load|show|view) more(?: vehicles?| results?)?$/i.test(button.text));
}
