import { promises as fs } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page, type Response } from "playwright-core";
import { assertPublicWebsiteUrl } from "../shared/url-policy";
import { assertSandboxedChromeConfiguration, dedicatedChromeArguments, findInstalledChrome } from "../../main/services/browser";
import { installPopupGuards } from "./overlays";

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
  private browserContext: BrowserContext | null = null;
  private chromeProcess: ChildProcess | null = null;
  private activeContext: BrowserContext | null = null;
  private activePage: Page | null = null;

  constructor(private readonly profilePath = path.join(os.tmpdir(), "nhtsa-recall-assistant-inventory-chrome")) {}

  async openSite(rootUrl: string): Promise<InventoryBrowserPage> {
    await this.ensureBrowser();
    const context = this.browserContext!;
    if (this.activePage && !this.activePage.isClosed()) await this.closeSite(context);
    this.activeContext = context;
    context.setDefaultNavigationTimeout(45_000);
    context.setDefaultTimeout(15_000);
    const page = context.pages().find((candidate) => !candidate.isClosed() && candidate.url() === "about:blank")
      ?? context.pages().find((candidate) => !candidate.isClosed())
      ?? await context.newPage();
    this.activePage = page;
    // The top-level dealership URL and every crawler navigation are validated
    // before use. Subresources are left to Chrome's normal security model so
    // dealer security checks, maps, cookies, and required scripts can load.
    installPopupGuards(page);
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
    const page = this.activePage;
    this.activePage = null;
    if (page && !page.isClosed()) {
      await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined);
      page.removeAllListeners("response");
      await page.goto("about:blank", { waitUntil: "commit", timeout: 5_000 }).catch(() => undefined);
    }
  }

  async cancelActive(): Promise<void> {
    const context = this.activeContext;
    this.activeContext = null;
    if (context) await this.closeSite(context);
  }

  async disconnect(): Promise<void> {
    await this.cancelActive();
    const browser = this.browser;
    this.browser = null;
    this.browserContext = null;
    if (browser) await browser.close().catch(() => undefined);
    const chromeProcess = this.chromeProcess;
    this.chromeProcess = null;
    if (chromeProcess && chromeProcess.exitCode === null) chromeProcess.kill();
  }

  private async ensureBrowser(): Promise<void> {
    if (this.browser?.isConnected() && this.browserContext) return;
    await fs.mkdir(this.profilePath, { recursive: true });
    const executablePath = await findInstalledChrome();
    const port = await this.availableLoopbackPort();
    const args = [
      ...dedicatedChromeArguments(),
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${this.profilePath}`,
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ];
    assertSandboxedChromeConfiguration(args);
    // Chrome is launched normally and then controlled through its official
    // DevTools endpoint. This lets dealership security checks and cookies run
    // normally without spoofing a browser identity or bypassing a challenge.
    this.chromeProcess = spawn(executablePath, args, { detached: false, windowsHide: true, stdio: "ignore" });
    const endpoint = await this.waitForDevToolsEndpoint(port, this.chromeProcess);
    this.browser = await chromium.connectOverCDP(endpoint);
    this.browserContext = this.browser.contexts()[0];
    if (!this.browserContext) throw new Error("The dedicated inventory Chrome profile did not create a browser context.");
    // Keep one blank target alive. Some installed Chrome builds reject a CDP
    // Target.createTarget call when automation has closed the final tab.
    const pages = this.browserContext.pages();
    for (const page of pages.slice(1)) await page.close().catch(() => undefined);
    if (pages[0] && pages[0].url() !== "about:blank") await pages[0].goto("about:blank", { waitUntil: "commit", timeout: 5_000 }).catch(() => undefined);
  }

  private async availableLoopbackPort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.unref();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        server.close((error) => error ? reject(error) : resolve(port));
      });
    });
  }

  private async waitForDevToolsEndpoint(port: number, process: ChildProcess): Promise<string> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (process.exitCode !== null) break;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (response.ok) {
          const value = await response.json() as { webSocketDebuggerUrl?: string };
          if (value.webSocketDebuggerUrl) return value.webSocketDebuggerUrl;
        }
      } catch {
        // Chrome needs a short moment to create the local DevTools endpoint.
      }
      await new Promise((resolve) => setTimeout(resolve, 125));
    }
    if (process.exitCode === null) process.kill();
    throw new Error("The dedicated inventory Chrome window could not be connected. Close any older inventory Chrome window and try again.");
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
