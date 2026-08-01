import { sameDealershipHost } from "../shared/url-policy";
import type { PageSnapshot } from "./adapters/types";

const INVENTORY_PATTERN = /(?:inventory|vehicles?|cars?|shop|search|new|used|pre[- ]?owned)/i;
const DETAIL_PATTERN = /(?:vehicle[-_/ ]?detail|vehicle[-_/ ]?details|\/vdp\/|\/auto\/|\/inventory\/[^/?#]+\/[^/?#]+)/i;
const BLOCKED_PATTERN = /(?:access denied|forbidden|automated requests|unusual traffic|verify you are human|captcha|temporarily blocked|security check)/i;
const FAILURE_PATTERN = /(?:something went wrong|technical difficulties|temporarily unavailable|troubleshooting|service unavailable)/i;

function unique(values: string[]): string[] { return [...new Set(values.filter(Boolean))]; }

export function dealershipNameFromSnapshot(snapshot: PageSnapshot): string {
  const candidate = snapshot.meta["og:site_name"] || snapshot.meta["application-name"] || snapshot.title.split(/[|–—-]/)[0] || new URL(snapshot.url).hostname;
  return candidate.replace(/\s+/g, " ").trim().slice(0, 300);
}

export function discoverInventoryLinks(snapshot: PageSnapshot, rootUrl: string): string[] {
  return unique(snapshot.anchors.filter((anchor) => sameDealershipHost(anchor.href, rootUrl) && INVENTORY_PATTERN.test(`${anchor.text} ${anchor.href}`)).map((anchor) => anchor.href)).slice(0, 500);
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

export function pageFailureKind(snapshot: PageSnapshot): "blocked" | "temporary" | null {
  const text = `${snapshot.title} ${snapshot.bodyText}`;
  if (BLOCKED_PATTERN.test(text)) return "blocked";
  if (FAILURE_PATTERN.test(text)) return "temporary";
  return null;
}

export function hasLoadMoreControl(snapshot: PageSnapshot): boolean {
  return snapshot.buttons.some((button) => !button.disabled && /^(?:load|show|view) more(?: vehicles?| results?)?$/i.test(button.text));
}
