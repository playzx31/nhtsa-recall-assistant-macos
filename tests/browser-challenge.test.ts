import { describe, expect, it } from "vitest";
import { assertSandboxedChromeConfiguration, chromePathsForPlatform, dedicatedChromeArguments, hasNoSandboxArgument, isInteractiveChallengeFrame } from "../src/main/services/browser";

describe("visible human-verification detection", () => {
  it("ignores NHTSA's visible badge for an invisible reCAPTCHA", () => {
    expect(isInteractiveChallengeFrame({
      url: "https://www.google.com/recaptcha/api2/anchor?ar=1&k=site-key&size=invisible&cb=123",
      visible: true,
      width: 256,
      height: 60,
    })).toBe(false);
  });

  it("recognizes a visible reCAPTCHA challenge dialog", () => {
    expect(isInteractiveChallengeFrame({
      url: "https://www.google.com/recaptcha/api2/bframe?hl=en&v=123",
      visible: true,
      width: 400,
      height: 580,
    })).toBe(true);
  });

  it("recognizes a visible reCAPTCHA checkbox", () => {
    expect(isInteractiveChallengeFrame({
      url: "https://www.google.com/recaptcha/api2/anchor?ar=1&k=site-key&size=normal",
      visible: true,
      width: 304,
      height: 78,
    })).toBe(true);
  });

  it("ignores hidden or collapsed challenge frames", () => {
    expect(isInteractiveChallengeFrame({
      url: "https://www.google.com/recaptcha/api2/bframe?hl=en&v=123",
      visible: false,
      width: 400,
      height: 580,
    })).toBe(false);
    expect(isInteractiveChallengeFrame({
      url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/if/ov2/av0/rcv",
      visible: true,
      width: 1,
      height: 1,
    })).toBe(false);
  });

  it("does not treat an unrelated frame containing the word challenge as CAPTCHA", () => {
    expect(isInteractiveChallengeFrame({
      url: "https://example.com/marketing/challenge-stories",
      visible: true,
      width: 800,
      height: 600,
    })).toBe(false);
  });
});

describe("dedicated browser sandbox verification", () => {
  it("rejects only the actual no-sandbox command-line switch", () => {
    expect(hasNoSandboxArgument(["chrome.exe", "--no-sandbox", "--start-maximized"])).toBe(true);
    expect(hasNoSandboxArgument(["chrome.exe", "--no-sandbox=true"])).toBe(true);
    expect(hasNoSandboxArgument(["chrome.exe", "--start-maximized"])).toBe(false);
  });

  it("contains only Google Chrome candidates and no Edge fallback", () => {
    const candidates = chromePathsForPlatform("win32", {
      LOCALAPPDATA: "C:\\Users\\Tester\\AppData\\Local",
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
    });
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    expect(candidates.every((candidate) => /Google[\\/]Chrome[\\/]Application[\\/]chrome\.exe$/i.test(candidate))).toBe(true);
    expect(candidates.some((candidate) => /msedge|Microsoft[\\/]Edge/i.test(candidate))).toBe(false);
  });

  it("recognizes system and per-user Google Chrome installations on macOS", () => {
    expect(chromePathsForPlatform("darwin", {}, "/Users/tester")).toEqual([
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Users/tester/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]);
  });

  it("uses a sandboxed launch configuration without an internal diagnostics URL", () => {
    const args = dedicatedChromeArguments();
    expect(() => assertSandboxedChromeConfiguration(args)).not.toThrow();
    expect(hasNoSandboxArgument(args)).toBe(false);
    expect(args.some((argument) => /^(?:chrome|edge):\/\//i.test(argument))).toBe(false);
  });
});
