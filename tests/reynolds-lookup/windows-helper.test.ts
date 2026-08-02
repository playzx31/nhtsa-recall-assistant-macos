import { describe, expect, it } from "vitest";
import { GuardedReynoldsScreenDriver } from "../../src/reynolds-lookup/main/screen-driver";

describe("Windows Reynolds helper", () => {
  it.runIf(process.platform === "win32")("starts invisibly, enumerates windows, and shuts down without input", async () => {
    const driver = new GuardedReynoldsScreenDriver();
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
  }, 20_000);
});
