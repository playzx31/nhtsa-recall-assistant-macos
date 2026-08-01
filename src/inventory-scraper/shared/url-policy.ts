import dns from "node:dns/promises";
import net from "node:net";
import { createHash } from "node:crypto";
import type { SubmittedWebsite, WebsiteValidationResult } from "./contracts";

const MAX_WEBSITES = 100;
const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

function stableId(value: string): string {
  return `site-${createHash("sha256").update(value).digest("hex").slice(0, 16)}`;
}

function normalizeHostInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("Enter a dealership website URL.");
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) return trimmed;
  if (!/^[\w.-]+(?::\d+)?(?:[/?#]|$)/u.test(trimmed) || !trimmed.split(/[/?#]/, 1)[0].includes(".")) {
    throw new Error("The website address is incomplete or malformed.");
  }
  return `https://${trimmed}`;
}

export function isPrivateOrUnsafeIp(value: string): boolean {
  const ip = value.toLowerCase().split("%")[0];
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0
      || a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127)
      || a >= 224;
  }
  if (net.isIP(ip) === 6) {
    return ip === "::" || ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe8")
      || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb") || ip.startsWith("ff")
      || ip.startsWith("::ffff:127.") || ip.startsWith("::ffff:10.") || ip.startsWith("::ffff:192.168.");
  }
  return false;
}

export function normalizeDealershipUrl(value: string): { originalUrl: string; normalizedUrl: string; hostname: string } {
  const originalUrl = value.trim();
  const parsed = new URL(normalizeHostInput(originalUrl));
  if (!HTTP_PROTOCOLS.has(parsed.protocol)) throw new Error("Only public HTTP and HTTPS website addresses are supported.");
  if (parsed.username || parsed.password) throw new Error("Website addresses containing usernames or passwords are not supported.");
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("Local and private-network website addresses are not supported.");
  }
  if (net.isIP(hostname) && isPrivateOrUnsafeIp(hostname)) throw new Error("Local and private-network website addresses are not supported.");
  parsed.hostname = hostname;
  parsed.hash = "";
  if ((parsed.protocol === "https:" && parsed.port === "443") || (parsed.protocol === "http:" && parsed.port === "80")) parsed.port = "";
  if (!parsed.pathname) parsed.pathname = "/";
  return { originalUrl, normalizedUrl: parsed.toString(), hostname };
}

export function validateWebsiteInputs(values: string[]): WebsiteValidationResult {
  const accepted: SubmittedWebsite[] = [];
  const rejected: WebsiteValidationResult["rejected"] = [];
  const duplicateUrls: string[] = [];
  const seenUrls = new Set<string>();
  const domainCounts = new Map<string, number>();
  for (const value of values.slice(0, MAX_WEBSITES)) {
    if (!value.trim()) continue;
    try {
      const normalized = normalizeDealershipUrl(value);
      if (seenUrls.has(normalized.normalizedUrl)) {
        duplicateUrls.push(normalized.originalUrl);
        continue;
      }
      seenUrls.add(normalized.normalizedUrl);
      domainCounts.set(normalized.hostname, (domainCounts.get(normalized.hostname) ?? 0) + 1);
      accepted.push({
        id: stableId(normalized.normalizedUrl),
        ...normalized,
        domainDuplicate: false,
        warnings: [],
      });
    } catch (error) {
      rejected.push({ originalUrl: value.trim(), reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (values.filter((value) => value.trim()).length > MAX_WEBSITES) {
    rejected.push({ originalUrl: `Items after website ${MAX_WEBSITES}`, reason: `A maximum of ${MAX_WEBSITES} websites can be validated at once.` });
  }
  for (const site of accepted) {
    if ((domainCounts.get(site.hostname) ?? 0) > 1) {
      site.domainDuplicate = true;
      site.warnings.push("Another submitted address uses the same domain.");
    }
  }
  return { accepted, rejected, duplicateUrls };
}

export type HostResolver = (hostname: string) => Promise<string[]>;

async function defaultResolver(hostname: string): Promise<string[]> {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

export async function assertPublicWebsiteUrl(value: string, resolveHost: HostResolver = defaultResolver): Promise<URL> {
  const normalized = normalizeDealershipUrl(value);
  const parsed = new URL(normalized.normalizedUrl);
  const addresses = net.isIP(parsed.hostname) ? [parsed.hostname] : await resolveHost(parsed.hostname);
  if (!addresses.length || addresses.some(isPrivateOrUnsafeIp)) {
    throw new Error("The website resolved to a local or private-network address and was blocked.");
  }
  return parsed;
}

export function sameDealershipHost(candidate: string, root: string): boolean {
  try {
    const canonical = (hostname: string) => hostname.toLowerCase().replace(/^www\./, "");
    const candidateHost = canonical(new URL(candidate).hostname);
    const rootHost = canonical(new URL(root).hostname);
    return candidateHost === rootHost || candidateHost.endsWith(`.${rootHost}`);
  } catch {
    return false;
  }
}

export function diagnosticUrl(value: string): string {
  try {
    const parsed = new URL(value);
    for (const key of [...new Set([...parsed.searchParams.keys()])]) parsed.searchParams.set(key, "[redacted]");
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "[invalid website address]";
  }
}
