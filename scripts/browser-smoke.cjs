const { promises: fs } = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

(async () => {
  const root = "C:\\Users\\Kenne\\Documents\\Codex\\2026-07-29\\i-have-enough-information-to-write\\work";
  const profile = path.join(root, "live-browser-smoke-profile");
  const output = path.join(root, "live-browser-smoke.json");
  const screenshot = path.join(root, "live-browser-smoke.png");
  const executablePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const context = await chromium.launchPersistentContext(profile, { executablePath, headless: false, viewport: { width: 1280, height: 900 } });
  try {
    const page = context.pages()[0] || await context.newPage();
    const response = await page.goto("https://www.nhtsa.gov/recalls", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(3500);
    const data = await page.evaluate(() => ({
      title: document.title,
      url: location.href,
      bodyMentionsVin: /VIN/i.test(document.body.innerText),
      inputs: [...document.querySelectorAll("input")].map((input) => ({ name: input.name, id: input.id, placeholder: input.placeholder, ariaLabel: input.getAttribute("aria-label"), type: input.type, visible: Boolean(input.offsetWidth || input.offsetHeight || input.getClientRects().length) })),
      visibleButtons: [...document.querySelectorAll("button")].filter((button) => Boolean(button.offsetWidth || button.offsetHeight || button.getClientRects().length)).map((button) => (button.innerText || button.getAttribute("aria-label") || "").trim()).filter(Boolean).slice(0, 80),
      vinText: document.body.innerText.split("\n").filter((line) => /VIN|Unrepaired Recall/i.test(line)).slice(0, 50),
    }));
    await page.screenshot({ path: screenshot, fullPage: false });
    await fs.writeFile(output, JSON.stringify({ ok: response?.ok() ?? false, status: response?.status(), capturedAt: new Date().toISOString(), ...data }, null, 2));
  } finally {
    await context.close();
  }
})().catch(async (error) => {
  const file = "C:\\Users\\Kenne\\Documents\\Codex\\2026-07-29\\i-have-enough-information-to-write\\work\\live-browser-smoke.json";
  await fs.writeFile(file, JSON.stringify({ ok: false, error: error.stack || String(error), capturedAt: new Date().toISOString() }, null, 2));
  process.exitCode = 1;
});
