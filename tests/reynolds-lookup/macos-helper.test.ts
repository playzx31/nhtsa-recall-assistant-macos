import { describe, expect, it } from "vitest";
import { GuardedMacReynoldsScreenDriver, macHelperPath } from "../../src/reynolds-lookup/main/screen-driver";

describe("macOS Reynolds helper", () => {
  it("resolves the development and packaged helper without relying on the current directory", () => {
    expect(macHelperPath(false, "/ignored", "/project").replace(/\\/g, "/")).toMatch(/\/project\/assets\/macos-helper\/NHTSA Recall Assistant Screen Helper$/);
    expect(macHelperPath(true, "/Applications/Test.app/Contents/Resources", "/ignored").replace(/\\/g, "/")).toBe("/Applications/Test.app/Contents/Resources/macos-helper/NHTSA Recall Assistant Screen Helper");
  });

  it.runIf(process.platform === "darwin")("starts locally, checks permissions, enumerates windows, and shuts down without input", async () => {
    const driver = new GuardedMacReynoldsScreenDriver();
    try {
      const connection = await driver.testConnection();
      expect(connection.supported).toBe(true);
      expect(typeof connection.connected).toBe("boolean");
      expect(connection.message.length).toBeGreaterThan(10);
      if (connection.connected) {
        const capture = await driver.captureClient();
        expect(capture.byteLength).toBeGreaterThan(1_000);
      }
    } finally {
      await driver.dispose();
    }
  }, 30_000);

  it.runIf(process.platform !== "darwin")("refuses to send input outside macOS", async () => {
    const driver = new GuardedMacReynoldsScreenDriver();
    const connection = await driver.testConnection();
    expect(connection.supported).toBe(false);
    expect(connection.connected).toBe(false);
    await driver.dispose();
  });
});
