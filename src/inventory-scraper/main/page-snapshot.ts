import type { PageSnapshot } from "./adapters/types";

export function collectInventoryPageSnapshot(publicJson: unknown[] = []): PageSnapshot {
  const parseJsonSafely = (value: string): unknown | undefined => {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 2_000_000 || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return undefined;
    try { return JSON.parse(trimmed) as unknown; } catch { return undefined; }
  };
  const text = (value: string | null | undefined, limit = 100_000): string => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  const absolute = (value: string | null | undefined): string => {
    try { return new URL(value ?? "", document.baseURI).toString(); } catch { return ""; }
  };
  const jsonLd: unknown[] = [];
  const inlineJson: unknown[] = [];
  for (const script of Array.from(document.querySelectorAll("script"))) {
    const raw = script.textContent ?? "";
    const parsed = parseJsonSafely(raw);
    if (parsed === undefined) continue;
    if ((script.getAttribute("type") ?? "").toLowerCase().includes("ld+json")) jsonLd.push(parsed);
    else if (script.id === "__NEXT_DATA__" || (script.getAttribute("type") ?? "").toLowerCase().includes("json")) inlineJson.push(parsed);
  }
  const meta: Record<string, string> = {};
  for (const element of Array.from(document.querySelectorAll("meta[name], meta[property]"))) {
    const key = (element.getAttribute("name") ?? element.getAttribute("property") ?? "").toLowerCase();
    const value = text(element.getAttribute("content"), 2_000);
    if (key && value && !Object.prototype.hasOwnProperty.call(meta, key)) meta[key] = value;
  }
  const anchors = Array.from(document.querySelectorAll("a[href]")).slice(0, 5_000).map((anchor) => ({
    href: absolute(anchor.getAttribute("href")),
    text: text(anchor.textContent, 500),
    rel: text(anchor.getAttribute("rel"), 100),
  })).filter((anchor) => Boolean(anchor.href));
  const cardSelectors = [
    "[itemtype*='Vehicle']", "[data-vin]", "[data-vehicle-vin]", "[data-stock-number]",
    ".vehicle-card", ".inventory-listing", ".vehicle-listing", ".vehicle", "article",
  ];
  const cards: PageSnapshot["cards"] = [];
  const seenCards = new Set<Element>();
  for (const element of Array.from(document.querySelectorAll(cardSelectors.join(","))).slice(0, 5_000)) {
    if (seenCards.has(element)) continue;
    seenCards.add(element);
    const attributes: Record<string, string> = {};
    for (const attribute of Array.from(element.attributes)) {
      if (/^(data-|itemprop$)/i.test(attribute.name)) attributes[attribute.name.toLowerCase()] = text(attribute.value, 2_000);
    }
    const link = element.matches("a[href]") ? element : element.querySelector("a[href]");
    cards.push({ text: text(element.textContent, 8_000), href: absolute(link?.getAttribute("href")), attributes });
  }
  const buttons = Array.from(document.querySelectorAll("button, [role='button']")).slice(0, 1_000).map((button) => ({
    text: text(button.textContent, 500),
    disabled: button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true",
  }));
  const canonical = document.querySelector("link[rel='canonical']")?.getAttribute("href");
  const semanticBodyText = document.body?.innerText || Array.from(document.body?.querySelectorAll("h1,h2,h3,p,li,article,section") ?? [])
    .map((element) => element.textContent ?? "")
    .join(" ") || document.body?.textContent;
  return {
    url: location.href,
    title: text(document.title, 500),
    canonicalUrl: absolute(canonical),
    meta,
    anchors,
    cards,
    buttons,
    jsonLd,
    inlineJson,
    publicJson: publicJson.slice(0, 100),
    bodyText: text(semanticBodyText, 150_000),
  };
}
