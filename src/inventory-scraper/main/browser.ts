import { chromium, type Browser, type BrowserContext, type Page, type Response } from "playwright-core";
import { assertPublicWebsiteUrl } from "../shared/url-policy";
import { assertSandboxedChromeConfiguration, dedicatedChromeArguments, findInstalledChrome } from "../../main/services/browser";

const MAX_JSON_RESPONSES = 100;
const MAX_JSON_BYTES = 5_000_000;

export interface InventoryBrowserPage {
  context: BrowserContext;
  page: Page;
  takePublicJson(): unknown[];
}

function contentLength(response: Response): number | undefined {
  const raw = response.headers()["content-length"];
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

export class InventoryBrowserSession {
  private browser: Browser | null = null;
  private activeContext: BrowserContext | null = null;
  private readonly validatedHosts = new Map<string, boolean>();

  async openSite(): Promise<InventoryBrowserPage> {
    if (!this.browser?.isConnected()) {
      const executablePath = await findInstalledChrome();
      const args = dedicatedChromeArguments();
      assertSandboxedChromeConfiguration(args);
      this.browser = await chromium.launch({
        executablePath,
        headless: false,
        chromiumSandbox: true,
        ignoreDefaultArgs: ["--no-sandbox"],
        args,
      });
    }
    const context = await this.browser.newContext({ acceptDownloads: false, ignoreHTTPSErrors: false, viewport: null });
    this.activeContext = context;
    context.setDefaultNavigationTimeout(45_000);
    context.setDefaultTimeout(15_000);
    await context.route("**/*", async (route) => {
      const request = route.request();
      const resourceType = request.resourceType();
      if (["image", "media", "font"].includes(resourceType)) return route.abort("blockedbyclient");
      let parsed: URL;
      try { parsed = new URL(request.url()); } catch { return route.abort("blockedbyclient"); }
      if (!new Set(["http:", "https:"]).has(parsed.protocol)) return route.abort("blockedbyclient");
      if (["document", "xhr", "fetch"].includes(resourceType)) {
        const cached = this.validatedHosts.get(parsed.hostname);
        if (cached === false) return route.abort("blockedbyclient");
        if (cached === undefined) {
          try {
            await assertPublicWebsiteUrl(parsed.toString());
            this.validatedHosts.set(parsed.hostname, true);
          } catch {
            this.validatedHosts.set(parsed.hostname, false);
            return route.abort("blockedbyclient");
          }
        }
      }
      return route.continue();
    });
    const page = await context.newPage();
    const publicJson: unknown[] = [];
    page.on("response", (response) => {
      void this.captureJson(response, publicJson);
    });
    return {
      context,
      page,
      takePublicJson: () => publicJson.splice(0, publicJson.length),
    };
  }

  async fetchPublicText(context: BrowserContext, url: string, maximumBytes = 2_000_000): Promise<string> {
    await assertPublicWebsiteUrl(url);
    const response = await context.request.get(url, { failOnStatusCode: false, maxRedirects: 0, timeout: 20_000 });
    if (!response.ok()) return "";
    const length = Number(response.headers()["content-length"] ?? 0);
    if (length > maximumBytes) return "";
    const body = await response.body();
    return body.length <= maximumBytes ? body.toString("utf8") : "";
  }

  async closeSite(context: BrowserContext): Promise<void> {
    if (this.activeContext === context) this.activeContext = null;
    await context.close().catch(() => undefined);
  }

  async cancelActive(): Promise<void> {
    const context = this.activeContext;
    this.activeContext = null;
    if (context) await context.close().catch(() => undefined);
  }

  async disconnect(): Promise<void> {
    await this.cancelActive();
    const browser = this.browser;
    this.browser = null;
    if (browser) await browser.close().catch(() => undefined);
  }

  private async captureJson(response: Response, target: unknown[]): Promise<void> {
    if (target.length >= MAX_JSON_RESPONSES || !["xhr", "fetch"].includes(response.request().resourceType())) return;
    const contentType = response.headers()["content-type"]?.toLowerCase() ?? "";
    const length = contentLength(response);
    if (!contentType.includes("json") || (length !== undefined && length > MAX_JSON_BYTES)) return;
    try {
      const body = await response.body();
      if (body.length > MAX_JSON_BYTES) return;
      target.push(JSON.parse(body.toString("utf8")) as unknown);
    } catch {
      // Public responses that are not valid bounded JSON are intentionally ignored.
    }
  }
}
