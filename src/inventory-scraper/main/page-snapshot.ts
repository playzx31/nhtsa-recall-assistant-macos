import type { PageSnapshot } from "./adapters/types";

export function collectInventoryPageSnapshot(publicJson: unknown[] = []): PageSnapshot {
  const parseJsonSafely = (value: string): unknown | undefined => {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 2_000_000 || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return undefined;
    try { return JSON.parse(trimmed) as unknown; } catch { return undefined; }
  };
  const text = (value: string | null | undefined, limit = 100_000): string => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  const elementText = (element: Element, limit = 8_000): string => {
    const rendered = element instanceof HTMLElement ? element.innerText : "";
    if (rendered) return text(rendered, limit);
    // JSDOM and a few dealer widgets do not expose innerText. Joining the
    // direct child nodes preserves the visual separation between fields.
    return text(Array.from(element.childNodes).map((node) => node.textContent ?? "").join(" "), limit);
  };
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
  const cardContainerSelector = [
    "[itemtype*='Vehicle']", ".vehicle-card", ".inventory-listing", ".vehicle-listing",
    ".srp-vehicle-box", ".clean-design-srp-card", ".inventory-panel.vehicle",
    ".srp-card", ".invMainCell", ".inventory-item", ".vehicle-item",
    "[class*='inventory-result']", "[class*='vehicle-result']", "article",
  ].join(",");
  const detailLinkSelector = [
    "a[href*='/viewdetails/']", "a[href*='/vehicle-details/']", "a[href*='/vdp/']",
    "a[href*='/details/used-']", "a[href*='/Inventory/Details/']", "a[href*='/inventory/used-']",
    "a[href*='/used-']", "a[href*='/used/Ford/']",
  ].join(",");
  const cardRootSelector = `${cardContainerSelector},${detailLinkSelector}`;
  const cardSelectors = [cardRootSelector, "[data-vin]", "[data-vehicle-vin]", "[data-stock-number]"];
  const listingRootForMatch = (matched: Element): Element => {
    if (matched.matches(cardContainerSelector)) return matched;
    const known = matched.closest(cardContainerSelector);
    if (known) return known;
    const matchedHref = matched instanceof HTMLAnchorElement ? matched.getAttribute("href") ?? "" : "";
    let current = matched.parentElement;
    for (let depth = 0; current && depth < 8; depth += 1, current = current.parentElement) {
      const content = elementText(current, 8_000);
      const detailTargets = new Set(Array.from(current.querySelectorAll(detailLinkSelector)).map((link) => absolute(link.getAttribute("href"))).filter(Boolean));
      if (detailTargets.size > 1) break;
      const vins = new Set(content.match(/\b[A-HJ-NPR-Z0-9]{17}\b/gi) ?? []);
      if (detailTargets.size <= 1 && vins.size <= 1 && /\b(?:19|20)\d{2}\s+Ford\b/i.test(content) && /\b[\d,]+\s*(?:miles?|mi)\b/i.test(content)) return current;
    }
    return matched;
  };
  const cards: PageSnapshot["cards"] = [];
  const seenCards = new Set<Element>();
  for (const matched of Array.from(document.querySelectorAll(cardSelectors.join(","))).slice(0, 5_000)) {
    // VIN attributes often live on an icon, image, or finance widget. Lift those
    // nodes to the complete listing card before extracting fields.
    const element = listingRootForMatch(matched);
    if (seenCards.has(element)) continue;
    seenCards.add(element);
    const attributes: Record<string, string> = {};
    for (const attribute of Array.from(element.attributes)) {
      if (/^(data-|itemprop$)/i.test(attribute.name)) attributes[attribute.name.toLowerCase()] = text(attribute.value, 2_000);
    }
    for (const name of ["data-vin", "data-vehicle-vin", "data-stock-number", "data-stock", "data-year", "data-make", "data-model", "data-trim", "data-mileage", "data-condition"]) {
      if (attributes[name]) continue;
      const owner = element.querySelector(`[${name}]`);
      const value = text(owner?.getAttribute(name), 2_000);
      if (value) attributes[name] = value;
    }
    if (!attributes["data-vin"] && !attributes["data-vehicle-vin"]) {
      const vinText = text(element.querySelector(".vin,[class~='vin'],[itemprop='vehicleIdentificationNumber']")?.textContent, 200);
      const vin = vinText.match(/[A-HJ-NPR-Z0-9]{17}/i)?.[0];
      if (vin) attributes["data-vin"] = vin;
    }
    if (!attributes["data-stock-number"] && !attributes["data-stock"]) {
      const stock = text(element.querySelector(".stocknumber,[class~='stock-number'],[itemprop='sku']")?.textContent, 200);
      if (stock) attributes["data-stock-number"] = stock;
    }
    const heading = Array.from(element.querySelectorAll("h1,h2,h3,h4,[class*='vehicle-title'],[class*='vehicle-name'],img[alt]"))
      .map((candidate) => candidate instanceof HTMLImageElement ? candidate.alt : candidate.textContent ?? "")
      .map((value) => text(value, 500))
      .find((value) => /(?:19|20)\d{2}\s+Ford\b/i.test(value));
    if (heading) attributes["data-title"] = heading;
    const link = element.matches("a[href]") ? element : element.querySelector(`${detailLinkSelector},a[href]`);
    const href = absolute(link?.getAttribute("href"));
    if (!attributes["data-condition"]) {
      if (/\/(?:used|pre[-_]?owned)(?:[-/]|$)/i.test(href) || /\b(?:used|pre-owned|certified pre-owned)\b/i.test(text(element.textContent, 2_000))) attributes["data-condition"] = "used";
      else if (/\/new\//i.test(href)) attributes["data-condition"] = "new";
    }
    const card = { text: elementText(element, 8_000), href, attributes };
    const duplicateIndex = href ? cards.findIndex((existing) => existing.href === href) : -1;
    if (duplicateIndex >= 0) {
      if (card.text.length > cards[duplicateIndex].text.length) cards[duplicateIndex] = card;
    } else cards.push(card);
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
