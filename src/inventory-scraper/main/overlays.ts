import type { Page } from "playwright-core";

const HUMAN_VERIFICATION = /(?:captcha|verify you are human|security challenge|unusual traffic|access denied)/i;
const OVERLAY_SELECTOR = [
  "[role='dialog']", "dialog", "[aria-modal='true']", ".modal.show", ".modal.in",
  "[class*='popup'][class*='show']", "[class*='overlay'][class*='active']",
  "[class*='overlay'][class*='visible']", "[id*='cookie']", "[class*='cookie']",
].join(",");
const CLOSE_SELECTOR = [
  "button[aria-label='Close']", "button[aria-label='close']", "[role='button'][aria-label='Close']",
  "button[title='Close']", "[data-dismiss='modal']", "[data-bs-dismiss='modal']",
  ".modal-close", ".popup-close", ".close-button", "button.close",
].join(",");
const DECISION_TEXT = /^(?:accept(?: all)?|allow all|agree|i agree|continue|got it|okay|ok|no thanks|not now|maybe later|decline|reject all)$/i;

export interface OverlayDismissal {
  dismissed: number;
  humanVerificationVisible: boolean;
}

export function installPopupGuards(page: Page): void {
  page.on("dialog", (dialog) => { void dialog.dismiss().catch(() => undefined); });
  page.on("popup", (popup) => { void popup.close().catch(() => undefined); });
}

export async function dismissNonEssentialOverlays(page: Page): Promise<OverlayDismissal> {
  let dismissed = 0;
  let humanVerificationVisible = false;
  for (let pass = 0; pass < 3; pass += 1) {
    const overlays = page.locator(OVERLAY_SELECTOR);
    const count = Math.min(await overlays.count().catch(() => 0), 25);
    let changed = false;
    for (let index = 0; index < count; index += 1) {
      const overlay = overlays.nth(index);
      if (!await overlay.isVisible().catch(() => false)) continue;
      const content = await overlay.innerText({ timeout: 1_000 }).catch(() => "");
      if (HUMAN_VERIFICATION.test(content)) {
        humanVerificationVisible = true;
        continue;
      }
      const closeControls = overlay.locator(CLOSE_SELECTOR);
      const closeCount = Math.min(await closeControls.count().catch(() => 0), 10);
      let closed = false;
      for (let controlIndex = 0; controlIndex < closeCount; controlIndex += 1) {
        const control = closeControls.nth(controlIndex);
        if (!await control.isVisible().catch(() => false)) continue;
        await control.click({ timeout: 2_000 }).catch(() => undefined);
        closed = true;
        break;
      }
      if (!closed) {
        const decisions = overlay.locator("button, [role='button'], a");
        const decisionCount = Math.min(await decisions.count().catch(() => 0), 30);
        for (let controlIndex = 0; controlIndex < decisionCount; controlIndex += 1) {
          const control = decisions.nth(controlIndex);
          if (!await control.isVisible().catch(() => false)) continue;
          const label = (await control.innerText({ timeout: 500 }).catch(() => "")).replace(/\s+/g, " ").trim();
          if (!DECISION_TEXT.test(label)) continue;
          await control.click({ timeout: 2_000 }).catch(() => undefined);
          closed = true;
          break;
        }
      }
      if (closed) {
        dismissed += 1;
        changed = true;
        await page.waitForTimeout(100);
      }
    }
    if (!changed) break;
  }
  return { dismissed, humanVerificationVisible };
}
