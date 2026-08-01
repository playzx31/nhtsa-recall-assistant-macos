import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright-core";
import type { RecallCard, RecallResult, WorkflowState } from "../../shared/contracts";
import { classifyRecallCards } from "../../shared/recalls";
import { isConfirmedZeroResultText, LookupSafetyError, verifyLookupEvidence } from "../../shared/lookup-safety";

const NHTSA_RECALL_URL = "https://www.nhtsa.gov/recalls";

export type AttentionKind = "captcha" | "layout" | "blocked";

export class AttentionRequiredError extends Error {
  constructor(message: string, readonly kind: AttentionKind) { super(message); }
}

export class TransientLookupError extends Error {
  constructor(message: string, readonly statusCode?: number) { super(message); }
}

export interface LookupCallbacks {
  state(state: WorkflowState): void;
  log?(message: string, details?: string): void;
}

export interface RecallSourceAdapter {
  launch(): Promise<void>;
  disconnect(): Promise<void>;
  lookup(vin: string, callbacks: LookupCallbacks): Promise<RecallResult>;
  screenshot(filePath: string): Promise<void>;
  bringToFront(): Promise<void>;
}

interface PageExtraction {
  bodyText: string;
  displayedVins: string[];
  cards: RecallCard[];
  zeroCandidateTexts: string[];
}

export interface ChallengeFrameState {
  url: string;
  visible: boolean;
  width: number;
  height: number;
}

export interface ResultReadinessState {
  url: string;
  bodyText: string;
  fingerprint: string;
  mutations: number;
}

export function resultFingerprintFromBodyText(bodyText: string): string {
  const normalized = bodyText.replace(/\s+/g, " ").trim();
  const resultStart = normalized.search(/\bVIN:\s*[A-HJ-NPR-Z0-9]{17}\b/i);
  if (resultStart < 0) return "";
  const resultText = normalized.slice(resultStart);
  if (!/\d+\s*Unrepaired Recalls\s*associated with this VIN/i.test(resultText)) return "";
  return resultText.slice(0, 4_000);
}

export function isExpectedFreshResult(
  state: ResultReadinessState,
  expectedVin: string,
  previousUrl: string,
  previousFingerprint: string,
): boolean {
  const normalizedVin = expectedVin.trim().toUpperCase();
  let resultVin = "";
  try {
    resultVin = new URL(state.url).searchParams.get("vymm")?.trim().toUpperCase() ?? "";
  } catch {
    return false;
  }
  const normalizedBody = state.bodyText.replace(/\s+/g, " ").toUpperCase();
  const displayedVinMatches = normalizedBody.includes(`VIN: ${normalizedVin}`);
  const counter = state.fingerprint.match(/(\d+)\s*Unrepaired Recalls\s*associated with this VIN/i);
  const resultCount = counter ? Number(counter[1]) : Number.NaN;
  const resultDetailsLoaded = resultCount === 0 || /Manufacturer Recall Number/i.test(state.fingerprint);
  const pageChanged = state.url !== previousUrl || state.mutations > 0;
  return resultVin === normalizedVin
    && displayedVinMatches
    && Number.isFinite(resultCount)
    && resultDetailsLoaded
    && pageChanged
    && state.fingerprint.length > 0
    && state.fingerprint !== previousFingerprint;
}

export function isInteractiveChallengeFrame(frame: ChallengeFrameState): boolean {
  if (!frame.visible || frame.width < 180 || frame.height < 60) return false;
  const url = frame.url.toLowerCase();
  const recaptchaDialog = /\/recaptcha\/(?:api2|enterprise)\/bframe(?:[/?]|$)/.test(url);
  const recaptchaCheckbox = /\/recaptcha\/(?:api2|enterprise)\/anchor(?:[/?]|$)/.test(url)
    && !/[?&]size=invisible(?:&|$)/.test(url);
  const hcaptcha = /hcaptcha\.com\/.*(?:challenge|checkbox)/.test(url);
  const cloudflare = /challenges\.cloudflare\.com\//.test(url);
  return recaptchaDialog || recaptchaCheckbox || hcaptcha || cloudflare;
}

export function chromePathsForPlatform(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv = process.env,
  userHome = os.homedir(),
): string[] {
  if (platform === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      path.posix.join(userHome, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
    ];
  }
  if (platform === "linux") {
    return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"];
  }
  const local = environment.LOCALAPPDATA ?? "";
  const programFiles = environment.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 = environment["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  return [...new Set([
    path.win32.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    path.win32.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    local ? path.win32.join(local, "Google", "Chrome", "Application", "chrome.exe") : "",
  ].filter(Boolean))];
}

export function possibleChromePaths(): string[] {
  return chromePathsForPlatform(process.platform);
}

export async function findInstalledChrome(): Promise<string> {
  for (const candidate of possibleChromePaths()) {
    if (candidate && await fs.access(candidate).then(() => true).catch(() => false)) return candidate;
  }
  throw new Error("Google Chrome could not be found. Please install Google Chrome before running NHTSA Recall Assistant.");
}

export function hasNoSandboxArgument(args: string[]): boolean {
  return args.some((arg) => /^--no-sandbox(?:=|$)/i.test(arg.trim()));
}

export function dedicatedChromeArguments(): string[] {
  return ["--start-maximized"];
}

export function assertSandboxedChromeConfiguration(args: string[]): void {
  if (hasNoSandboxArgument(args)) {
    throw new Error("The dedicated browser is configured with --no-sandbox and cannot be started safely.");
  }
}

export async function launchDedicatedChromeContext(profilePath: string): Promise<BrowserContext> {
  await fs.mkdir(profilePath, { recursive: true });
  const executablePath = await findInstalledChrome();
  const args = dedicatedChromeArguments();
  assertSandboxedChromeConfiguration(args);
  // This dedicated persistent profile retains site state without locking or
  // modifying the user's everyday Chrome profile.
  const context = await chromium.launchPersistentContext(profilePath, {
    executablePath,
    headless: false,
    chromiumSandbox: true,
    ignoreDefaultArgs: ["--no-sandbox"],
    viewport: null,
    args,
    ignoreHTTPSErrors: false,
  });
  return context;
}

export class NhtsaBrowserAdapter implements RecallSourceAdapter {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private lastVin = "";
  private latestSiteFailureStatus: number | undefined;

  constructor(
    private readonly profilePath: string,
    private readonly diagnosticsPath: string,
  ) {}

  async launch(): Promise<void> {
    if (this.context && this.page && !this.page.isClosed()) {
      if (!this.page.url().startsWith(NHTSA_RECALL_URL)) {
        await this.page.goto(NHTSA_RECALL_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
      }
      await this.page.bringToFront();
      return;
    }
    await fs.mkdir(this.profilePath, { recursive: true });
    await fs.mkdir(this.diagnosticsPath, { recursive: true });
    this.context = await launchDedicatedChromeContext(this.profilePath);
    this.context.on("response", (response) => {
      const status = response.status();
      if (response.url().includes("nhtsa.gov") && (status === 403 || status === 429 || status >= 500)) this.latestSiteFailureStatus = status;
    });
    this.page = this.context.pages()[0] ?? await this.context.newPage();
    await this.page.goto(NHTSA_RECALL_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await this.page.bringToFront();
  }

  async disconnect(): Promise<void> {
    await this.context?.close().catch(() => undefined);
    this.context = null;
    this.page = null;
  }

  async bringToFront(): Promise<void> { await this.requirePage().bringToFront(); }

  async screenshot(filePath: string): Promise<void> {
    const page = this.requirePage();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await page.screenshot({ path: filePath, fullPage: true }).catch(async () => {
      await page.screenshot({ path: filePath, fullPage: false });
    });
  }

  async lookup(vin: string, callbacks: LookupCallbacks): Promise<RecallResult> {
    await this.launch();
    const page = this.requirePage();
    this.latestSiteFailureStatus = undefined;
    if (this.lastVin === vin) await page.goto(NHTSA_RECALL_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await this.assertNoChallenge(page);
    callbacks.state("Searching");
    const input = await this.findVinInput(page);
    await input.click();
    await input.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await input.press("Backspace");
    await input.fill(vin);
    const actualValue = (await input.inputValue()).trim().toUpperCase();
    if (actualValue !== vin) throw new AttentionRequiredError("The NHTSA VIN field did not retain the intended VIN. Automation paused.", "layout");
    await this.verifyCounterWhenPresent(page);
    const previousUrl = page.url();
    const previousFingerprint = await this.resultFingerprint(page);
    await this.installMutationCounter(page);
    const searchButton = await this.findSearchButton(page, input);
    await searchButton.click();
    callbacks.state("Waiting for result");
    const freshness = await this.waitForResultMutation(page, vin, previousUrl, previousFingerprint);
    await this.assertNoChallenge(page);
    if (this.latestSiteFailureStatus) {
      const status = this.latestSiteFailureStatus;
      if (status === 403 || status === 429) throw new AttentionRequiredError(`NHTSA returned HTTP ${status}. The run is paused and will not bypass rate control.`, "blocked");
      throw new TransientLookupError(`NHTSA returned HTTP ${status}.`, status);
    }
    callbacks.state("Verifying result VIN");
    const extraction = await this.extractPage(page);
    const zeroConfirmed = extraction.zeroCandidateTexts.some(isConfirmedZeroResultText);
    try {
      verifyLookupEvidence({
        expectedVin: vin,
        displayedVins: extraction.displayedVins,
        previousFingerprint,
        currentFingerprint: freshness.fingerprint,
        domMutated: freshness.mutations > 0 || freshness.navigated,
        cardCount: extraction.cards.length,
        zeroConfirmed,
      });
    } catch (error) {
      if (error instanceof LookupSafetyError) throw new AttentionRequiredError(error.message, "layout");
      throw error;
    }
    callbacks.state("Extracting");
    callbacks.state("Classifying");
    this.lastVin = vin;
    const result = classifyRecallCards(vin, extraction.cards);
    if (result.clear && !zeroConfirmed) {
      throw new AttentionRequiredError("A blank result was not accepted as clear because NHTSA did not confirm zero unrepaired recalls.", "layout");
    }
    return result;
  }

  private requirePage(): Page {
    if (!this.page || this.page.isClosed()) throw new Error("The dedicated browser is not connected.");
    return this.page;
  }

  private async findVinInput(page: Page): Promise<Locator> {
    const candidates = [
      page.getByRole("textbox", { name: /vin/i }),
      page.locator('input[name*="vin" i]'),
      page.locator('input[id*="vin" i]'),
      page.locator('input[placeholder*="vin" i]'),
    ];
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      for (const candidate of candidates) {
        if (await candidate.count() > 0 && await candidate.first().isVisible().catch(() => false)) return candidate.first();
      }
      await page.waitForTimeout(250);
    }
    const vinTab = page.getByRole("tab", { name: /vin/i }).or(page.getByRole("button", { name: /^vin$/i })).first();
    if (await vinTab.isVisible().catch(() => false)) {
      await vinTab.click();
      for (const candidate of candidates) {
        if (await candidate.count() > 0 && await candidate.first().isVisible().catch(() => false)) return candidate.first();
      }
    }
    throw new AttentionRequiredError("The NHTSA VIN lookup field could not be found. The page may have changed.", "layout");
  }

  private async findSearchButton(page: Page, input: Locator): Promise<Locator> {
    const form = input.locator("xpath=ancestor::form[1]");
    if (await form.count()) {
      const formButton = form.getByRole("button", { name: /search/i });
      if (await formButton.count() && await formButton.first().isVisible()) return formButton.first();
    }
    const button = page.getByRole("button", { name: /^search$/i });
    for (let index = 0; index < await button.count(); index += 1) {
      if (await button.nth(index).isVisible()) return button.nth(index);
    }
    throw new AttentionRequiredError("The blue NHTSA Search button could not be found. The page may have changed.", "layout");
  }

  private async verifyCounterWhenPresent(page: Page): Promise<void> {
    const counter = page.getByText(/VIN Lookup:\s*17\s*\/\s*17/i);
    if (await counter.count() > 0) {
      await counter.first().waitFor({ state: "visible", timeout: 5_000 });
      return;
    }
    const body = await page.locator("body").innerText();
    if (/VIN Lookup:\s*\d+\s*\/\s*17/i.test(body)) {
      throw new AttentionRequiredError("NHTSA did not report VIN Lookup: 17/17 after entry. Nothing was searched.", "layout");
    }
  }

  private async installMutationCounter(page: Page): Promise<void> {
    await page.evaluate(() => {
      const holder = window as unknown as { __nhtsaRecallAssistantObserver?: MutationObserver; __nhtsaRecallAssistantMutations?: number };
      holder.__nhtsaRecallAssistantObserver?.disconnect();
      holder.__nhtsaRecallAssistantMutations = 0;
      holder.__nhtsaRecallAssistantObserver = new MutationObserver(() => { holder.__nhtsaRecallAssistantMutations = (holder.__nhtsaRecallAssistantMutations ?? 0) + 1; });
      holder.__nhtsaRecallAssistantObserver.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    });
  }

  private async waitForResultMutation(
    page: Page,
    expectedVin: string,
    previousUrl: string,
    previousFingerprint: string,
  ): Promise<{ fingerprint: string; mutations: number; navigated: boolean }> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const state = await this.readResultReadinessState(page);
        if (isExpectedFreshResult(state, expectedVin, previousUrl, previousFingerprint)) {
          await page.waitForTimeout(700);
          const settled = await this.readResultReadinessState(page);
          if (isExpectedFreshResult(settled, expectedVin, previousUrl, previousFingerprint)) {
            return {
              fingerprint: settled.fingerprint,
              mutations: settled.mutations,
              navigated: settled.url !== previousUrl,
            };
          }
        }
      } catch {
        // A full NHTSA navigation briefly destroys the old execution context.
      }
      await page.waitForTimeout(250);
    }
    await this.assertNoChallenge(page);
    throw new TransientLookupError("Timed out waiting for a new NHTSA result. The prior page was not reused.");
  }

  private async resultFingerprint(page: Page): Promise<string> {
    const bodyText = await page.locator("body").innerText();
    return resultFingerprintFromBodyText(bodyText);
  }

  private async readResultReadinessState(page: Page): Promise<ResultReadinessState> {
    const state = await page.evaluate(() => {
      const holder = window as unknown as { __nhtsaRecallAssistantMutations?: number };
      return {
        url: window.location.href,
        bodyText: document.body.innerText,
        mutations: holder.__nhtsaRecallAssistantMutations ?? 0,
      };
    });
    return {
      ...state,
      fingerprint: resultFingerprintFromBodyText(state.bodyText),
    };
  }

  private async assertNoChallenge(page: Page): Promise<void> {
    const challengeFrame = (await Promise.all(page.frames().filter((frame) => frame !== page.mainFrame()).map(async (frame) => {
      try {
        const element = await frame.frameElement();
        const [visible, box] = await Promise.all([element.isVisible(), element.boundingBox()]);
        return isInteractiveChallengeFrame({
          url: frame.url(),
          visible,
          width: box?.width ?? 0,
          height: box?.height ?? 0,
        });
      } catch {
        return false;
      }
    }))).some(Boolean);
    const body = await page.locator("body").innerText().catch(() => "");
    if (challengeFrame || /(?:verify (?:you are|that you're) human|human verification|i'm not a robot|unusual traffic|security challenge|complete the security check|checking your browser)/i.test(body)) {
      await page.bringToFront();
      throw new AttentionRequiredError("Human verification is required in the dedicated browser. Complete it there, then choose Resume.", "captcha");
    }
  }

  private async extractPage(page: Page): Promise<PageExtraction> {
    return page.evaluate(() => {
      const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
      const all = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,dt,dd,div,span,p,strong,b,label")];
      const exactLabel = (element: Element, text: string) => clean(element.textContent).replace(/:$/, "").toLowerCase() === text.toLowerCase();
      const valueForLabel = (label: Element): string => {
        const next = label.nextElementSibling;
        if (next && clean(next.textContent)) return clean(next.textContent);
        const parent = label.parentElement;
        if (!parent) return "";
        const full = clean(parent.textContent);
        return clean(full.replace(new RegExp(`^${clean(label.textContent).replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\s*:?\\s*`, "i"), ""));
      };
      const cards = all.filter((element) => exactLabel(element, "Manufacturer Recall Number")).map((numberLabel) => {
        let card: Element | null = numberLabel.parentElement;
        while (card && !/Recall Status/i.test(clean(card.textContent))) card = card.parentElement;
        if (!card) return null;
        const number = valueForLabel(numberLabel);
        const statusLabel = [...card.querySelectorAll("h1,h2,h3,h4,h5,h6,dt,dd,div,span,p,strong,b,label")]
          .find((element) => exactLabel(element, "Recall Status"));
        const status = statusLabel ? valueForLabel(statusLabel) : "";
        if (!number || !status) return null;
        return { manufacturerRecallNumber: number, recallStatus: status };
      }).filter((card): card is { manufacturerRecallNumber: string; recallStatus: string } => Boolean(card));
      const bodyText = document.body.innerText;
      const displayedVins = [...new Set((bodyText.toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) ?? []))];
      const zeroCandidateTexts = [...document.querySelectorAll("main *, #main-content *, [role=main] *")]
        .map((element) => clean(element.textContent))
        .filter((text) => text.length > 0 && text.length < 100 && /^0\s*Unrepaired Recalls\s*associated with this VIN\.?$/i.test(text));
      return {
        bodyText,
        displayedVins,
        cards,
        zeroCandidateTexts,
      };
    });
  }
}
