import { promises as fs } from "node:fs";
import path from "node:path";
import { type BrowserContext, type Locator, type Page } from "playwright-core";
import type { RecallResult } from "../../shared/contracts";
import {
  classifyFordCampaignCards,
  fordVinTransitionMode,
  isFordLocationDialogText,
  isFordTroubleshootingText,
  isVerifiedFordResult,
  isVerifiedFreshFordResult,
  normalizeFordVin,
  type FordCampaignCard,
  type FordCampaignCategory,
} from "../../shared/ford";
import {
  AttentionRequiredError,
  TransientLookupError,
  isInteractiveChallengeFrame,
  launchDedicatedChromeContext,
  type LookupCallbacks,
  type RecallSourceAdapter,
} from "./browser";

const FORD_RECALL_URL = "https://www.ford.com/support/recalls-details/";
const MAX_VIN_TRANSITION_ATTEMPTS = 3;
const POST_SEARCH_SYNC_TIMEOUT_MS = 2_500;

interface FordResultState {
  fingerprint: string;
  displayedVin: string;
  mutations: number;
  recognized: boolean;
  bodyText: string;
}

interface SelectedPanelDetails {
  title: string;
  campaignValue: string;
  availabilityText: string;
}

class FordVinMismatchError extends Error {
  constructor(readonly expectedVin: string, readonly actualVin: string) {
    super(`Ford displayed VIN ${actualVin || "(missing)"} instead of ${expectedVin}.`);
  }
}

export class FordBrowserAdapter implements RecallSourceAdapter {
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
      if (!this.page.url().startsWith("https://www.ford.com/support/recalls")) {
        await this.page.goto(FORD_RECALL_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
      }
      await this.dismissKnownOverlays(this.page);
      await this.page.bringToFront();
      return;
    }
    await fs.mkdir(this.profilePath, { recursive: true });
    await fs.mkdir(this.diagnosticsPath, { recursive: true });
    // One visible Chrome context is reused for the entire VIN batch. Its
    // dedicated profile retains Ford cookies and the user's location choice.
    this.context = await launchDedicatedChromeContext(this.profilePath);
    this.context.on("response", (response) => {
      const status = response.status();
      const resourceType = response.request().resourceType();
      const relevantRequest = resourceType === "document"
        || (["fetch", "xhr"].includes(resourceType) && /recall|campaign|vin/i.test(response.url()));
      if (relevantRequest && response.url().includes("ford.com") && (status === 403 || status === 429 || status >= 500)) this.latestSiteFailureStatus = status;
    });
    this.page = this.context.pages()[0] ?? await this.context.newPage();
    await this.page.goto(FORD_RECALL_URL, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await this.dismissKnownOverlays(this.page);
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
    await page.screenshot({ path: filePath, fullPage: true }).catch(async () => page.screenshot({ path: filePath, fullPage: false }));
  }

  async lookup(vin: string, callbacks: LookupCallbacks): Promise<RecallResult> {
    await this.launch();
    const page = this.requirePage();
    this.latestSiteFailureStatus = undefined;
    const loadedResult = await this.readResultState(page).catch(() => ({ displayedVin: "" }));
    const transitionMode = fordVinTransitionMode(this.lastVin, loadedResult.displayedVin);
    await this.dismissKnownOverlays(page);
    await this.assertLocationChoiceComplete(page);
    await this.assertNoChallenge(page);

    let state: FordResultState;
    if (transitionMode === "subsequent") {
      callbacks.log?.(`Preparing next Ford VIN: ${vin}. Search will be submitted before the required refresh.`);
      state = await this.transitionToNextVin(page, vin, callbacks);
    } else {
      callbacks.log?.(`Processing first Ford VIN: ${vin}. No transition refresh is required.`);
      callbacks.state("Searching");
      const previousFingerprint = await this.enterAndSubmitVin(page, vin, callbacks, false);
      callbacks.state("Waiting for result");
      try {
        state = await this.waitForFreshResult(page, vin, previousFingerprint, 45_000);
      } catch (error) {
        if (!(error instanceof TransientLookupError)) throw error;
        callbacks.state("Retry waiting");
        callbacks.log?.(`Ford's first result for VIN ${vin} did not become verifiable. Cooling down before Search -> Refresh recovery.`);
        await page.waitForTimeout(10_000);
        const lateState = await this.readResultState(page).catch(() => null);
        if (lateState && isVerifiedFreshFordResult(vin, lateState.displayedVin, lateState.recognized, lateState.fingerprint, previousFingerprint, lateState.mutations)) {
          callbacks.log?.(`Ford's delayed first result for VIN ${vin} was verified without another submission.`);
          state = lateState;
        } else {
          state = await this.transitionToNextVin(page, vin, callbacks);
        }
      }
    }
    await this.dismissKnownOverlays(page);
    await this.assertLocationChoiceComplete(page);
    await this.assertNoChallenge(page);
    if (this.latestSiteFailureStatus) {
      const status = this.latestSiteFailureStatus;
      if (status === 403 || status === 429) throw new AttentionRequiredError(`Ford returned HTTP ${status}. The run paused and will not bypass site controls.`, "blocked");
      throw new TransientLookupError(`Ford returned HTTP ${status}.`, status);
    }

    callbacks.state("Verifying result VIN");
    if (normalizeFordVin(state.displayedVin) !== normalizeFordVin(vin)) {
      throw new AttentionRequiredError(`Ford displayed VIN ${state.displayedVin || "(missing)"} instead of ${vin}. Nothing was saved.`, "layout");
    }
    if (!state.recognized) {
      throw new AttentionRequiredError("Ford's VIN-specific recall sections were not recognized. Nothing was saved.", "layout");
    }

    callbacks.state("Extracting");
    callbacks.log?.(`Ford VIN verified: ${vin}. Reading VIN-specific campaigns.`);
    const cards = await this.extractCampaignCards(page, callbacks);
    callbacks.state("Classifying");
    const result = classifyFordCampaignCards(vin, cards);
    this.lastVin = vin;
    return result;
  }

  private requirePage(): Page {
    if (!this.page || this.page.isClosed()) throw new Error("The dedicated Ford browser is not connected.");
    return this.page;
  }

  private async refreshFordAfterSearch(page: Page, vin: string, callbacks: LookupCallbacks): Promise<Page> {
    callbacks.state("Waiting for result");
    callbacks.log?.(`Search submitted for VIN ${vin}. Refreshing Ford now, before reading any recall data.`);
    try {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForLoadState("load", { timeout: 15_000 }).catch(() => undefined);
    } catch {
      throw new TransientLookupError(`Ford did not finish the required post-Search refresh for VIN ${vin}. Nothing was saved for this row.`);
    }
    const refreshedPage = this.requirePage();
    await refreshedPage.waitForTimeout(750);
    await this.dismissKnownOverlays(refreshedPage);
    await this.assertLocationChoiceComplete(refreshedPage);
    await this.assertNoChallenge(refreshedPage);
    callbacks.log?.(`Ford post-Search refresh completed for VIN ${vin}. Waiting for the refreshed VIN result.`);
    return refreshedPage;
  }

  private async enterAndSubmitVin(page: Page, vin: string, callbacks: LookupCallbacks, subsequent: boolean): Promise<string> {
    const expectedVin = normalizeFordVin(vin);
    let input: Locator | null = null;
    for (let inputAttempt = 1; inputAttempt <= 3; inputAttempt += 1) {
      input = await this.findVinInput(page);
      await input.scrollIntoViewIfNeeded();
      await input.click();
      callbacks.log?.(subsequent ? `Clearing the previous VIN before entering ${expectedVin}.` : `Entering first VIN ${expectedVin}.`);
      await input.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
      await input.press("Backspace");
      if (await input.inputValue()) await input.fill("");
      await input.type(expectedVin, { delay: 35 });
      if (normalizeFordVin(await input.inputValue()) === expectedVin) break;
      input = null;
      callbacks.log?.(`Ford VIN input verification failed for ${expectedVin}; retrying input ${inputAttempt}/3.`);
    }
    if (!input) {
      throw new AttentionRequiredError(`The Ford VIN field did not retain ${expectedVin} after three input attempts. Automation paused.`, "layout");
    }
    callbacks.log?.(`Ford VIN input verified: ${expectedVin}.`);
    // Ford commits part of its form state on blur. Tab away and allow the
    // visible validation state to settle before clicking Search.
    await input.press("Tab");
    await page.waitForTimeout(800);
    const previous = await this.readResultState(page);
    await this.installMutationCounter(page);
    await this.dismissKnownOverlays(page);
    const search = await this.findSearchButton(page, input);
    callbacks.log?.(`Clicking Ford Search for VIN ${expectedVin}.`);
    const submissionSignal = page.waitForResponse((response) => {
      const resourceType = response.request().resourceType();
      return response.url().includes("ford.com")
        && (resourceType === "document" || (["fetch", "xhr"].includes(resourceType) && /recall|campaign|vin|vehicle/i.test(response.url())));
    }, { timeout: POST_SEARCH_SYNC_TIMEOUT_MS }).then(() => true).catch(() => false);
    await search.click({ delay: 120 });
    await Promise.race([
      submissionSignal,
      page.waitForTimeout(1_500).then(() => false),
    ]);
    callbacks.log?.(`Ford Search submitted for VIN ${expectedVin}.`);
    return previous.fingerprint;
  }

  private async transitionToNextVin(page: Page, vin: string, callbacks: LookupCallbacks): Promise<FordResultState> {
    let lastFailure = "Ford did not expose a verified result.";
    for (let attempt = 1; attempt <= MAX_VIN_TRANSITION_ATTEMPTS; attempt += 1) {
      try {
        callbacks.log?.(`VIN transition attempt ${attempt}/${MAX_VIN_TRANSITION_ATTEMPTS} for ${vin}: clear -> enter -> Search -> refresh -> verify.`);
        callbacks.state("Searching");
        await this.enterAndSubmitVin(page, vin, callbacks, true);
        const refreshedPage = await this.refreshFordAfterSearch(page, vin, callbacks);
        callbacks.state("Waiting for result");
        const state = await this.waitForRefreshedResult(refreshedPage, vin, 45_000);
        callbacks.state("Verifying result VIN");
        callbacks.log?.(`Ford VIN verified after refresh: ${vin}.`);
        return state;
      } catch (error) {
        if (error instanceof AttentionRequiredError) throw error;
        const observed = await this.readResultState(page).catch(() => null);
        const actualVin = normalizeFordVin(observed?.displayedVin ?? (error instanceof FordVinMismatchError ? error.actualVin : ""));
        lastFailure = error instanceof Error ? error.message : String(error);
        callbacks.log?.(
          `VIN VERIFICATION FAILED for ${vin}. Retry ${attempt}/${MAX_VIN_TRANSITION_ATTEMPTS}.`,
          `Expected: ${vin}. Actual: ${actualVin || "missing"}. ${lastFailure}`,
        );
        if (attempt === MAX_VIN_TRANSITION_ATTEMPTS) break;
        callbacks.state("Retry waiting");
        await page.waitForTimeout(3_000);
        if (page.isClosed()) break;
        if (!page.url().startsWith("https://www.ford.com/support/recalls")) {
          await page.goto(FORD_RECALL_URL, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
        }
        await this.dismissKnownOverlays(page);
        await this.assertLocationChoiceComplete(page);
        await this.assertNoChallenge(page);
      }
    }
    throw new AttentionRequiredError(`Ford could not verify VIN ${vin} after ${MAX_VIN_TRANSITION_ATTEMPTS} Search -> Refresh attempts. Nothing was scraped or written. Last problem: ${lastFailure}`, "layout");
  }

  private async findVinInput(page: Page): Promise<Locator> {
    const candidates = [
      page.getByRole("textbox", { name: /^VIN$/i }),
      page.getByLabel(/^VIN$/i),
      page.locator('input[name*="vin" i]'),
      page.locator('input[id*="vin" i]'),
    ];
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      for (const candidate of candidates) {
        const count = await candidate.count();
        for (let index = 0; index < count; index += 1) {
          if (await candidate.nth(index).isVisible().catch(() => false)) return candidate.nth(index);
        }
      }
      await page.waitForTimeout(250);
    }
    throw new AttentionRequiredError("The Ford VIN field could not be found. The page may have changed.", "layout");
  }

  private async findSearchButton(page: Page, input: Locator): Promise<Locator> {
    const form = input.locator("xpath=ancestor::form[1]");
    if (await form.count()) {
      const scoped = form.getByRole("button", { name: /^Search$/i });
      const count = await scoped.count();
      for (let index = 0; index < count; index += 1) {
        const button = scoped.nth(index);
        if (await button.isVisible().catch(() => false) && await button.isEnabled()) return button;
      }
    }
    const buttons = page.getByRole("button", { name: /^Search$/i });
    const count = await buttons.count();
    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index);
      if (await button.isVisible().catch(() => false) && await button.isEnabled()) return button;
    }
    throw new AttentionRequiredError("The Ford Search button is unavailable. The page may have changed.", "layout");
  }

  private async installMutationCounter(page: Page): Promise<void> {
    await page.evaluate(() => {
      const holder = window as unknown as { __fordRecallObserver?: MutationObserver; __fordRecallMutations?: number };
      holder.__fordRecallObserver?.disconnect();
      holder.__fordRecallMutations = 0;
      holder.__fordRecallObserver = new MutationObserver(() => { holder.__fordRecallMutations = (holder.__fordRecallMutations ?? 0) + 1; });
      holder.__fordRecallObserver.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    });
  }

  private async readResultState(page: Page): Promise<FordResultState> {
    return page.evaluate(() => {
      const normalize = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
      const bodyText = normalize(document.body.innerText);
      const root = document.querySelector("#recalls-section");
      if (!root) return { fingerprint: "", displayedVin: "", mutations: 0, recognized: false, bodyText };
      const headings = [...root.querySelectorAll("h1,h2,h3,h4,h5,h6")];
      const recent = headings.find((element) => normalize(element.textContent).toLowerCase() === "recent recalls");
      let vinSpecificText = normalize((root as HTMLElement).innerText);
      const recentText = recent ? normalize((recent.parentElement as HTMLElement | null)?.innerText) : "";
      if (recentText) {
        const boundary = vinSpecificText.indexOf(recentText);
        if (boundary >= 0) vinSpecificText = vinSpecificText.slice(0, boundary);
      }
      const vinLine = [...root.querySelectorAll("p,dt,dd")]
        .map((element) => normalize(element.textContent))
        .find((text) => /^VIN\s*:/i.test(text));
      const displayedVin = vinLine?.toUpperCase().match(/[A-HJ-NPR-Z0-9]{17}/)?.[0]
        ?? vinSpecificText.toUpperCase().match(/VIN\s*:?\s*([A-HJ-NPR-Z0-9]{17})\b/)?.[1]
        ?? "";
      const recognized = /Safety and Environmental Recalls/i.test(vinSpecificText)
        || /Customer Satisfaction Programs/i.test(vinSpecificText)
        || /no (?:safety |environmental )?recalls/i.test(vinSpecificText);
      const holder = window as unknown as { __fordRecallMutations?: number };
      return {
        fingerprint: displayedVin ? vinSpecificText.slice(0, 8_000) : "",
        displayedVin,
        mutations: holder.__fordRecallMutations ?? 0,
        recognized,
        bodyText,
      };
    });
  }

  private async waitForFreshResult(page: Page, vin: string, previousFingerprint: string, timeoutMs = 60_000): Promise<FordResultState> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const state = await this.readResultState(page);
        if (isFordTroubleshootingText(state.bodyText)) {
          throw new TransientLookupError("Ford displayed its temporary troubleshooting page. The same Chrome session will cool down and retry this VIN once.");
        }
        if (isVerifiedFreshFordResult(vin, state.displayedVin, state.recognized, state.fingerprint, previousFingerprint, state.mutations)) {
          await page.waitForTimeout(500);
          const settled = await this.readResultState(page);
          if (settled.displayedVin === vin && settled.recognized && settled.fingerprint) return settled;
        }
      } catch (error) {
        if (error instanceof TransientLookupError) throw error;
        // Ford can briefly replace the application tree while the result loads.
      }
      await page.waitForTimeout(250);
    }
    await this.assertNoChallenge(page);
    const finalState = await this.readResultState(page).catch(() => ({ fingerprint: "", displayedVin: "", mutations: 0, recognized: false, bodyText: "" }));
    if (isFordTroubleshootingText(finalState.bodyText)) {
      throw new TransientLookupError("Ford displayed its temporary troubleshooting page. Nothing was saved for this VIN.");
    }
    throw new TransientLookupError(`Timed out waiting for a verified Ford result. Nothing was saved. Final page state: VIN ${finalState.displayedVin || "missing"}; recognized sections ${finalState.recognized ? "yes" : "no"}; result text ${finalState.fingerprint.length ? "present" : "missing"}.`);
  }

  private async waitForRefreshedResult(page: Page, vin: string, timeoutMs: number): Promise<FordResultState> {
    const deadline = Date.now() + timeoutMs;
    let mismatchedVin = "";
    let mismatchObservedAt = 0;
    while (Date.now() < deadline) {
      try {
        const state = await this.readResultState(page);
        if (isFordTroubleshootingText(state.bodyText)) {
          throw new TransientLookupError("Ford displayed its temporary troubleshooting page after refresh.");
        }
        if (isVerifiedFordResult(vin, state.displayedVin, state.recognized, state.fingerprint)) {
          await page.waitForTimeout(500);
          const settled = await this.readResultState(page);
          if (isVerifiedFordResult(vin, settled.displayedVin, settled.recognized, settled.fingerprint)) return settled;
        }
        const actualVin = normalizeFordVin(state.displayedVin);
        if (state.recognized && actualVin && actualVin !== normalizeFordVin(vin)) {
          if (actualVin !== mismatchedVin) {
            mismatchedVin = actualVin;
            mismatchObservedAt = Date.now();
          } else if (Date.now() - mismatchObservedAt >= 3_000) {
            throw new FordVinMismatchError(vin, actualVin);
          }
        } else {
          mismatchedVin = "";
          mismatchObservedAt = 0;
        }
      } catch (error) {
        if (error instanceof TransientLookupError || error instanceof FordVinMismatchError) throw error;
        // Ford can replace its application tree while the refreshed result hydrates.
      }
      await page.waitForTimeout(250);
    }
    await this.assertNoChallenge(page);
    const finalState = await this.readResultState(page).catch(() => ({ fingerprint: "", displayedVin: "", mutations: 0, recognized: false, bodyText: "" }));
    if (isFordTroubleshootingText(finalState.bodyText)) {
      throw new TransientLookupError("Ford displayed its temporary troubleshooting page after refresh. Nothing was saved.");
    }
    if (finalState.displayedVin && normalizeFordVin(finalState.displayedVin) !== normalizeFordVin(vin)) {
      throw new FordVinMismatchError(vin, finalState.displayedVin);
    }
    throw new TransientLookupError(`Timed out waiting for Ford's refreshed result for VIN ${vin}. Nothing was saved.`);
  }

  private async extractCampaignCards(page: Page, callbacks: LookupCallbacks): Promise<FordCampaignCard[]> {
    const cards: FordCampaignCard[] = [];
    const lists = page.locator('#recalls-section [role="tablist"]:visible');
    const listCount = await lists.count();
    let recognizedListCount = 0;
    for (let listIndex = 0; listIndex < listCount; listIndex += 1) {
      const list = lists.nth(listIndex);
      const section = await this.sectionForList(list);
      if (!section) continue;
      recognizedListCount += 1;
      const cardCount = await list.locator('[role="tab"]').count();
      const sectionLabel = section === "safety" ? "Safety and Environmental Recall" : "Customer Satisfaction Program";
      callbacks.log?.(`Found ${cardCount} ${sectionLabel} card${cardCount === 1 ? "" : "s"}.`);
      const panelIds = await list.locator('[role="tab"]').evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-controls") ?? ""));
      if (panelIds.length !== cardCount || panelIds.some((value) => !/^[A-Za-z0-9_-]+$/.test(value)) || new Set(panelIds).size !== cardCount) {
        throw new AttentionRequiredError(`Ford's ${sectionLabel} cards do not have unique, recognizable details-panel references. Nothing was saved.`, "layout");
      }
      const collectedBeforeSection = cards.length;
      for (let cardIndex = 0; cardIndex < cardCount; cardIndex += 1) {
        const controls = panelIds[cardIndex];
        const card = list.locator(`[role="tab"][aria-controls="${controls}"]`);
        if (await card.count() !== 1) throw new TransientLookupError("Ford changed the campaign card list while it was being processed.");
        await this.dismissKnownOverlays(page);
        callbacks.log?.(`Selecting ${sectionLabel} card ${cardIndex + 1} of ${cardCount}.`);
        await card.scrollIntoViewIfNeeded();
        await card.click();
        const details = await this.waitForSelectedPanel(page, card, controls);
        if (!details.campaignValue) {
          throw new AttentionRequiredError(`Ford's selected campaign card${details.title ? ` (${details.title})` : ""} is missing its dedicated Campaign field.`, "layout");
        }
        cards.push({ category: section, campaignValue: details.campaignValue, availabilityText: details.availabilityText, title: details.title });
        callbacks.log?.(`${section === "safety" ? "Safety campaign" : "CSP"} collected: ${details.title || "selected card"} → ${details.campaignValue.split("/", 1)[0].trim().toUpperCase()}`);
      }
      if (cards.length - collectedBeforeSection !== cardCount) {
        throw new TransientLookupError(`Ford reported ${cardCount} ${sectionLabel} cards, but not every selected card produced one verified Campaign value.`);
      }
      callbacks.log?.(`Verified all ${cardCount} ${sectionLabel} card${cardCount === 1 ? "" : "s"}.`);
    }
    if (recognizedListCount === 0) callbacks.log?.("No selectable Ford safety or Customer Satisfaction campaign cards were found.");
    return cards;
  }

  private async sectionForList(list: Locator): Promise<Exclude<FordCampaignCategory, "recent"> | null> {
    return list.evaluate((element) => {
      const normalize = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
      const root = element.closest("#recalls-section");
      if (!root) return null;
      const recent = [...root.querySelectorAll("h1,h2,h3,h4,h5,h6")]
        .find((heading) => normalize(heading.textContent).toLowerCase() === "recent recalls");
      if (recent && !(element.compareDocumentPosition(recent) & 4)) return null;
      let current: Element | null = element;
      for (let depth = 0; current && depth < 4; depth += 1, current = current.parentElement) {
        const previous = normalize(current.previousElementSibling?.textContent).toLowerCase();
        if (previous.startsWith("safety and environmental recalls")) return "safety";
        if (previous.startsWith("customer satisfaction programs")) return "customer-satisfaction";
      }
      return null;
    });
  }

  private async waitForSelectedPanel(page: Page, card: Locator, controls: string): Promise<SelectedPanelDetails> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const selected = await card.getAttribute("aria-selected").catch(() => null);
      const panels = page.locator('#recalls-section [role="tabpanel"]:visible');
      const panelCount = await panels.count();
      if (selected === "true" && panelCount === 1) {
        const panel = panels.nth(0);
        if (await panel.getAttribute("id") === controls) return this.extractSelectedPanel(panel);
      }
      await page.waitForTimeout(150);
    }
    throw new TransientLookupError("Ford did not confirm that the selected campaign card's details finished loading.");
  }

  private async extractSelectedPanel(panel: Locator): Promise<SelectedPanelDetails> {
    return panel.evaluate((element) => {
      const normalize = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
      const labels = [...element.querySelectorAll("p,dt,label,div,span,strong")];
      const campaignLabel = labels.find((candidate) => normalize(candidate.textContent).replace(/:$/, "").toLowerCase() === "campaign");
      const campaignValue = campaignLabel ? normalize(campaignLabel.nextElementSibling?.textContent) : "";
      const title = normalize(element.querySelector("h1,h2,h3,h4,h5,h6")?.textContent);
      const availabilityText = [...element.querySelectorAll('[role="region"]')]
        .filter((region) => Boolean((region as HTMLElement).offsetWidth || (region as HTMLElement).offsetHeight || region.getClientRects().length))
        .map((region) => normalize((region as HTMLElement).innerText))
        .join(" ");
      return { title, campaignValue, availabilityText };
    });
  }

  private async dismissKnownOverlays(page: Page): Promise<void> {
    const cookieCloseButtons = page.locator('#onetrust-banner-sdk button[aria-label*="close" i], #onetrust-banner-sdk button:has-text("Close")');
    for (let index = 0; index < await cookieCloseButtons.count(); index += 1) {
      const button = cookieCloseButtons.nth(index);
      if (await button.isVisible().catch(() => false)) {
        await button.click().catch(() => undefined);
        break;
      }
    }

    // Ford's location request is intentionally left untouched. The user can
    // choose Allow once and the dedicated Chrome profile will remember it.
  }

  private async assertLocationChoiceComplete(page: Page): Promise<void> {
    const dialogs = page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible, [data-testid*="location" i]:visible, [class*="location-modal" i]:visible');
    for (let index = 0; index < await dialogs.count(); index += 1) {
      const text = (await dialogs.nth(index).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      if (!isFordLocationDialogText(text)) continue;
      await page.bringToFront();
      throw new AttentionRequiredError("Ford is requesting a location choice in Chrome. Choose Allow or finish the visible location prompt once, then choose Resume. The dedicated Chrome profile will remember your choice.", "layout");
    }
  }

  private async assertNoChallenge(page: Page): Promise<void> {
    const challengeFrame = (await Promise.all(page.frames().filter((frame) => frame !== page.mainFrame()).map(async (frame) => {
      try {
        const element = await frame.frameElement();
        const [visible, box] = await Promise.all([element.isVisible(), element.boundingBox()]);
        return isInteractiveChallengeFrame({ url: frame.url(), visible, width: box?.width ?? 0, height: box?.height ?? 0 });
      } catch { return false; }
    }))).some(Boolean);
    const body = await page.locator("body").innerText().catch(() => "");
    if (challengeFrame || /(?:verify (?:you are|that you're) human|human verification|i'm not a robot|unusual traffic|security challenge|complete the security check|checking your browser)/i.test(body)) {
      await page.bringToFront();
      throw new AttentionRequiredError("Human verification is required in the dedicated Ford browser. Complete it there, then choose Resume.", "captcha");
    }
  }
}
