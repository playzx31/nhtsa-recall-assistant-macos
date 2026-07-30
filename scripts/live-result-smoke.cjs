const { promises: fs } = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

(async () => {
  const vin = "2FMPK4G93HBC32473";
  const root = "C:\\Users\\Kenne\\Documents\\Codex\\2026-07-29\\i-have-enough-information-to-write\\work";
  const context = await chromium.launchPersistentContext(path.join(root, "live-result-profile"), {
    executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: false,
    viewport: { width: 1400, height: 1000 },
  });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto("https://www.nhtsa.gov/recalls", { waitUntil: "domcontentloaded", timeout: 45000 });
    const input = page.locator("#ymm-vin-recalls-search-input");
    await input.waitFor({ state: "visible", timeout: 20000 });
    await input.fill(vin);
    const counterSeen = await page.getByText(/VIN Lookup:\s*17\s*\/\s*17/i).count();
    const form = input.locator("xpath=ancestor::form[1]");
    const search = form.getByRole("button", { name: /^search$/i });
    await search.click();
    await page.waitForFunction((expected) => document.body.innerText.includes(expected) && /Unrepaired Recalls associated with this VIN/i.test(document.body.innerText), vin, { timeout: 60000 });
    await page.waitForTimeout(1200);
    const data = await page.evaluate((expectedVin) => {
      const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
      const bodyText = document.body.innerText;
      const candidates = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,dt,dd,div,span,p,strong,b,label")]
        .filter((element) => /Manufacturer Recall Number|Recall Status|Unrepaired Recalls associated/i.test(clean(element.textContent)))
        .filter((element) => element.children.length < 4)
        .slice(0, 80)
        .map((element) => ({ tag: element.tagName, text: clean(element.textContent), html: element.outerHTML.slice(0, 1200), parentText: clean(element.parentElement?.textContent).slice(0, 1600) }));
      return {
        url: location.href,
        title: document.title,
        expectedVinPresent: bodyText.includes(expectedVin),
        displayedVins: [...new Set(bodyText.toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/g) || [])],
        zeroConfirmed: /0\s+Unrepaired Recalls associated with this VIN/i.test(bodyText),
        resultLines: bodyText.split("\n").map(clean).filter((line) => /Unrepaired Recalls associated|Manufacturer Recall Number|Recall Status|^2FMPK4G93HBC32473$/i.test(line)),
        candidates,
      };
    }, vin);
    await page.screenshot({ path: path.join(root, "live-result-smoke.png"), fullPage: true });
    await fs.writeFile(path.join(root, "live-result-smoke.json"), JSON.stringify({ ok: true, counterSeen, capturedAt: new Date().toISOString(), ...data }, null, 2));
  } finally { await context.close(); }
})().catch(async (error) => {
  const file = "C:\\Users\\Kenne\\Documents\\Codex\\2026-07-29\\i-have-enough-information-to-write\\work\\live-result-smoke.json";
  await fs.writeFile(file, JSON.stringify({ ok: false, error: error.stack || String(error), capturedAt: new Date().toISOString() }, null, 2));
  process.exitCode = 1;
});
