import { randomUUID } from "node:crypto";
import type { ReynoldsRect, ReynoldsScreenProfile } from "../shared/contracts";

export interface ReynoldsLayoutWord {
  text: string;
  confidence: number;
  rect: ReynoldsRect;
}

export interface ReynoldsLayoutRecognition {
  text: string;
  confidence: number;
  words: ReynoldsLayoutWord[];
}

export interface ReynoldsAutomationElement {
  name: string;
  automationId: string;
  controlType: string;
  className: string;
  enabled: boolean;
  keyboardFocusable: boolean;
  rect: ReynoldsRect;
}

interface DiscoveryInput {
  windowTitle: string;
  clientWidth: number;
  clientHeight: number;
  dpi: number;
  layout: ReynoldsLayoutRecognition;
  automationElements: ReynoldsAutomationElement[];
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function centerY(rect: ReynoldsRect): number { return rect.y + rect.height / 2; }
function right(rect: ReynoldsRect): number { return rect.x + rect.width; }

function within(rect: ReynoldsRect, width: number, height: number): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 && right(rect) <= width && rect.y + rect.height <= height;
}

function expand(rect: ReynoldsRect, padding: number, width: number, height: number): ReynoldsRect {
  const x = Math.max(0, Math.floor(rect.x - padding));
  const y = Math.max(0, Math.floor(rect.y - padding));
  return {
    x,
    y,
    width: Math.max(1, Math.min(width, Math.ceil(right(rect) + padding)) - x),
    height: Math.max(1, Math.min(height, Math.ceil(rect.y + rect.height + padding)) - y),
  };
}

function union(words: ReynoldsLayoutWord[], width: number, height: number, padding = 6): ReynoldsRect {
  if (!words.length) throw new Error("A required Reynolds screen label could not be located automatically.");
  const x0 = Math.min(...words.map((word) => word.rect.x));
  const y0 = Math.min(...words.map((word) => word.rect.y));
  const x1 = Math.max(...words.map((word) => right(word.rect)));
  const y1 = Math.max(...words.map((word) => word.rect.y + word.rect.height));
  return expand({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, padding, width, height);
}

function readingOrder(words: ReynoldsLayoutWord[]): ReynoldsLayoutWord[] {
  return [...words].sort((left, rightWord) => {
    const lineDistance = centerY(left.rect) - centerY(rightWord.rect);
    return Math.abs(lineDistance) <= 10 ? left.rect.x - rightWord.rect.x : lineDistance;
  });
}

function phrase(words: ReynoldsLayoutWord[], expected: string[]): ReynoldsLayoutWord[] {
  const ordered = readingOrder(words).filter((word) => normalize(word.text));
  for (let start = 0; start < ordered.length; start += 1) {
    const found: ReynoldsLayoutWord[] = [];
    let tokenIndex = 0;
    for (let index = start; index < Math.min(ordered.length, start + expected.length + 5); index += 1) {
      const tokens = normalize(ordered[index].text).split(" ").filter(Boolean);
      let accepted = false;
      for (const token of tokens) {
        if (token === expected[tokenIndex]) { tokenIndex += 1; accepted = true; }
        else if (tokenIndex > 0) break;
      }
      if (accepted) found.push(ordered[index]);
      if (tokenIndex === expected.length) return found;
      if (!accepted && tokenIndex > 0) break;
    }
  }
  return [];
}

function nearestVinEdit(label: ReynoldsLayoutWord, elements: ReynoldsAutomationElement[], width: number, height: number): ReynoldsAutomationElement | undefined {
  const labelY = centerY(label.rect);
  return elements
    .filter((element) => within(element.rect, width, height))
    .filter((element) => /edit|textbox|document/i.test(element.controlType) && element.enabled)
    .filter((element) => element.rect.width >= 45 && element.rect.height >= 16)
    .map((element) => {
      const identity = normalize(`${element.name} ${element.automationId}`);
      const exactVin = identity.split(" ").includes("vin");
      const toRight = element.rect.x >= label.rect.x - 10;
      const verticalDistance = Math.abs(centerY(element.rect) - labelY);
      const horizontalDistance = Math.max(0, element.rect.x - right(label.rect));
      const score = (exactVin ? 1_000 : 0) + (element.keyboardFocusable ? 100 : 0) + (toRight ? 80 : -500) - verticalDistance * 8 - horizontalDistance;
      return { element, score, verticalDistance };
    })
    .filter((candidate) => candidate.verticalDistance <= 60 && candidate.score > -100)
    .sort((left, rightCandidate) => rightCandidate.score - left.score)[0]?.element;
}

function visualVinRegion(label: ReynoldsLayoutWord, words: ReynoldsLayoutWord[], width: number, height: number): { region: ReynoldsRect; clickX: number } {
  const start = Math.min(width - 30, Math.ceil(right(label.rect) + 6));
  const rowWords = words.filter((word) => word.rect.x > start + 70 && Math.abs(centerY(word.rect) - centerY(label.rect)) <= Math.max(16, label.rect.height));
  const nextLabel = rowWords.sort((left, rightWord) => left.rect.x - rightWord.rect.x)[0];
  const end = Math.min(width - 8, nextLabel ? nextLabel.rect.x - 8 : start + Math.max(190, Math.min(360, width * 0.25)));
  const y = Math.max(0, Math.floor(label.rect.y - Math.max(6, label.rect.height * 0.55)));
  const region = { x: start, y, width: Math.max(60, end - start), height: Math.min(height - y, Math.max(30, Math.ceil(label.rect.height * 2.1))) };
  return { region, clickX: Math.min(right(region) - 8, region.x + Math.max(18, Math.min(32, region.width * 0.12))) };
}

function inferredPhoneHeader(typeHeader: ReynoldsLayoutWord, words: ReynoldsLayoutWord[]): ReynoldsLayoutWord | undefined {
  const headerLine = words.filter((word) => Math.abs(centerY(word.rect) - centerY(typeHeader.rect)) < 22);
  const cityStateWords = phrase(headerLine, ["city", "state"]);
  if (!cityStateWords.length) return undefined;
  const cityStateRight = Math.max(...cityStateWords.map((word) => right(word.rect)));
  const gap = typeHeader.rect.x - cityStateRight;
  const hasAddress = headerLine.some((word) => normalize(word.text) === "address" && word.rect.x < cityStateRight);
  const hasRightBoundary = headerLine.some((word) => word.rect.x > typeHeader.rect.x && /^(?:zip|email)$/.test(normalize(word.text)));
  if (!hasAddress || !hasRightBoundary || gap < 48 || gap > 320) return undefined;
  const x = Math.round(cityStateRight + Math.max(7, gap * 0.18));
  return {
    text: "Phone",
    confidence: Math.max(35, Math.min(typeHeader.confidence, ...cityStateWords.map((word) => word.confidence)) * 0.85),
    rect: { x, y: typeHeader.rect.y, width: Math.max(24, typeHeader.rect.x - x - 8), height: typeHeader.rect.height },
  };
}

export function discoverReynoldsScreen(input: DiscoveryInput): ReynoldsScreenProfile {
  const { clientWidth: width, clientHeight: height, layout } = input;
  if (width < 640 || height < 400) throw new Error("The Reynolds window is too small for safe automatic screen detection. Maximize Reynolds and reconnect.");
  const fullText = normalize(layout.text);
  if (!fullText.includes("search customers and vehicles")) throw new Error("Search Customers and Vehicles was not found. Open that Reynolds page and reconnect.");
  const windowIdentity = normalize(input.windowTitle);
  const connectionIdentity = `${windowIdentity} ${fullText}`;
  if (!connectionIdentity.includes("svc no appointment read") || !connectionIdentity.includes("era ignite") || !/(?:01 01|0101)/.test(connectionIdentity)) {
    throw new Error("The expected Reynolds ERA-IGNITE connection indicator was not recognized. Keep the Reynolds window visible and reconnect.");
  }

  const visibleWords = layout.words.filter((word) => word.confidence >= 10 && within(word.rect, width, height));
  const usableWords = visibleWords.filter((word) => word.confidence >= 35);
  const titleWords = phrase(usableWords, ["search", "customers", "and", "vehicles"]);
  if (!titleWords.length) throw new Error("The Reynolds page title was readable, but its position could not be located automatically.");

  const titleBottom = Math.max(...titleWords.map((titleWord) => titleWord.rect.y + titleWord.rect.height));
  const resultsLabel = visibleWords
    .filter((word) => normalize(word.text) === "results" && word.rect.y > titleBottom)
    .sort((left, rightWord) => left.rect.y - rightWord.rect.y)[0];
  const searchAreaBottom = resultsLabel?.rect.y ?? Math.min(height * 0.48, titleBottom + 340);
  const vinCandidates = usableWords.filter((word) => normalize(word.text) === "vin" && word.rect.y > titleBottom && word.rect.y < searchAreaBottom);
  const emailWords = usableWords.filter((word) => normalize(word.text).startsWith("email"));
  let vinLabel = vinCandidates
    .map((word) => {
      const emailBelow = emailWords.some((email) => email.rect.y > word.rect.y && email.rect.y - word.rect.y < 150 && Math.abs(email.rect.x - word.rect.x) < 160);
      const belowTitle = word.rect.y > Math.max(...titleWords.map((titleWord) => titleWord.rect.y));
      return { word, score: (emailBelow ? 500 : 0) + (belowTitle ? 100 : 0) + word.confidence - word.rect.y / height * 20 };
    })
    .sort((left, rightCandidate) => rightCandidate.score - left.score)[0]?.word;
  if (!vinLabel) {
    const searchEmail = emailWords
      .filter((word) => word.rect.y > titleBottom && word.rect.y < searchAreaBottom)
      .sort((left, rightWord) => rightWord.rect.x - left.rect.x)[0];
    if (searchEmail) {
      const estimatedY = Math.max(titleBottom + 6, Math.round(searchEmail.rect.y - Math.max(28, searchEmail.rect.height * 4)));
      vinLabel = {
        text: "VIN",
        confidence: Math.max(35, searchEmail.confidence * 0.85),
        rect: { x: searchEmail.rect.x, y: estimatedY, width: Math.max(24, searchEmail.rect.width), height: searchEmail.rect.height },
      };
    }
  }
  if (!vinLabel) throw new Error("The VIN label could not be located automatically. Keep the full Search Criteria area visible and reconnect.");

  const typeWords = visibleWords.filter((word) => normalize(word.text) === "type" && word.rect.y > vinLabel.rect.y + 25);
  let phoneHeader = visibleWords
    .filter((word) => normalize(word.text) === "phone" && !word.text.includes("#") && word.rect.y > vinLabel.rect.y + 25)
    .map((word) => {
      const adjacentType = typeWords.some((typeWord) => typeWord.rect.x > word.rect.x && typeWord.rect.x - right(word.rect) < 260 && Math.abs(centerY(typeWord.rect) - centerY(word.rect)) < 22);
      return { word, score: (adjacentType ? 700 : 0) + word.confidence - word.rect.y / height * 10 };
    })
    .sort((left, rightCandidate) => rightCandidate.score - left.score)[0]?.word;
  let typeHeader = phoneHeader ? typeWords
    .filter((word) => word.rect.x > phoneHeader!.rect.x && Math.abs(centerY(word.rect) - centerY(phoneHeader!.rect)) < 22)
    .sort((left, rightWord) => left.rect.x - rightWord.rect.x)[0] : undefined;
  if (!phoneHeader) {
    const inferred = typeWords
      .map((candidate) => ({ typeHeader: candidate, phoneHeader: inferredPhoneHeader(candidate, visibleWords) }))
      .filter((candidate): candidate is { typeHeader: ReynoldsLayoutWord; phoneHeader: ReynoldsLayoutWord } => Boolean(candidate.phoneHeader))
      .sort((left, rightCandidate) => rightCandidate.phoneHeader.confidence - left.phoneHeader.confidence)[0];
    phoneHeader = inferred?.phoneHeader;
    typeHeader = inferred?.typeHeader;
  }
  if (!phoneHeader) {
    const recognizedHeaders = ["address", "city state", "phone", "type", "zip", "email"]
      .filter((expected) => visibleWords.some((word) => normalize(word.text) === expected));
    throw new Error(`The customer-results Phone column could not be located automatically. Keep the results grid visible and reconnect. Recognized grid anchors: ${recognizedHeaders.join(", ") || "none"}.`);
  }
  if (!typeHeader) throw new Error("The Type column beside Phone could not be located, so the phone-only reading area was not safe to define.");

  const connectionStart = usableWords.find((word) => normalize(word.text) === "svc");
  const connectionWords = phrase(usableWords, ["svc", "no", "appointment", "read", "era", "ignite", "01", "01"]);
  const connectionLine = connectionStart ? (connectionWords.length ? connectionWords : usableWords.filter((word) => Math.abs(centerY(word.rect) - centerY(connectionStart.rect)) < 22)) : [];
  // ERA-IGNITE mirrors the connection identity in its native macOS window title. On
  // compact layouts the tiny in-client banner can disappear from OCR entirely.
  const connectionRegion = connectionLine.length ? union(connectionLine, width, height, 8) : { x: 0, y: 0, width: Math.min(width, 500), height: Math.min(height, 40) };
  const pageTitleRegion = union(titleWords, width, height, 8);

  const accessibleEdit = nearestVinEdit(vinLabel, input.automationElements, width, height);
  const fallback = visualVinRegion(vinLabel, usableWords, width, height);
  const vinInputRegion = accessibleEdit ? expand(accessibleEdit.rect, 3, width, height) : fallback.region;
  const vinClickPoint = accessibleEdit
    ? { x: Math.round(accessibleEdit.rect.x + accessibleEdit.rect.width / 2), y: Math.round(centerY(accessibleEdit.rect)) }
    : { x: Math.round(fallback.clickX), y: Math.round(centerY(fallback.region)) };

  const headerLine = usableWords.filter((word) => Math.abs(centerY(word.rect) - centerY(phoneHeader.rect)) < 22);
  const resultLeft = Math.max(0, Math.min(...headerLine.map((word) => word.rect.x)) - 8);
  const resultRight = Math.min(width, Math.max(...headerLine.map((word) => right(word.rect)), right(typeHeader.rect) + 160) + 8);
  const lowerSection = usableWords
    .filter((word) => word.rect.y > phoneHeader.rect.y + 70 && /vehicle|appointment/.test(normalize(word.text)))
    .sort((left, rightWord) => left.rect.y - rightWord.rect.y)[0];
  const resultBottom = Math.min(height - 4, lowerSection ? lowerSection.rect.y - 8 : phoneHeader.rect.y + Math.max(170, Math.min(300, height * 0.3)));
  const resultTop = Math.max(0, phoneHeader.rect.y - 10);
  const resultsRegion = { x: resultLeft, y: resultTop, width: Math.max(120, resultRight - resultLeft), height: Math.max(100, resultBottom - resultTop) };
  const phoneX = Math.max(resultLeft, phoneHeader.rect.x - 6);
  const phoneRight = Math.min(resultRight, typeHeader.rect.x - 4);
  const phoneY = Math.min(resultBottom - 20, phoneHeader.rect.y + phoneHeader.rect.height + 4);
  const phoneDataRegion = { x: phoneX, y: phoneY, width: Math.max(50, phoneRight - phoneX), height: Math.max(20, resultBottom - phoneY) };
  const phoneHeaderRegion = expand(phoneHeader.rect, 7, width, height);

  for (const region of [connectionRegion, pageTitleRegion, vinInputRegion, resultsRegion, phoneHeaderRegion, phoneDataRegion]) {
    if (!within(region, width, height)) throw new Error("Automatic Reynolds screen detection produced an unsafe region. No input was sent.");
  }
  if (vinClickPoint.x < vinInputRegion.x || vinClickPoint.x > right(vinInputRegion) || vinClickPoint.y < vinInputRegion.y || vinClickPoint.y > vinInputRegion.y + vinInputRegion.height) {
    throw new Error("The automatically located VIN focus point was outside the verified VIN region. No input was sent.");
  }

  const anchorConfidence = [vinLabel, phoneHeader, typeHeader, ...titleWords].reduce((sum, word) => sum + word.confidence, 0) / (3 + titleWords.length);
  const confidence = Math.min(0.99, Math.max(0, (anchorConfidence / 100) * (accessibleEdit ? 1 : 0.9)));
  if (confidence < 0.62) throw new Error("Automatic Reynolds screen detection confidence was too low. Keep Reynolds unobstructed and reconnect.");

  return {
    id: randomUUID(), discoveredAt: new Date().toISOString(), source: "automatic",
    vinLocator: accessibleEdit ? "accessibility" : "visual-anchor", confidence,
    windowTitle: input.windowTitle, clientWidth: width, clientHeight: height, dpi: input.dpi,
    connectionRegion, pageTitleRegion, vinInputRegion, vinClickPoint, resultsRegion, phoneHeaderRegion, phoneDataRegion,
  };
}
