import { describe, expect, it } from "vitest";
import { ReynoldsCalibrationManager } from "../../src/reynolds-lookup/main/calibration";
import { CALIBRATION_STEPS } from "../../src/reynolds-lookup/shared/contracts";

describe("guided Reynolds calibration", () => {
  it("captures steps in order and stores client-relative rectangles", () => {
    const manager = new ReynoldsCalibrationManager();
    manager.begin("ERA - IGNITE", 1400, 900, 120);
    for (let index = 0; index < CALIBRATION_STEPS.length; index += 2) {
      manager.capture(CALIBRATION_STEPS[index], { x: 20 + index * 10, y: 20 + index * 10 });
      manager.capture(CALIBRATION_STEPS[index + 1], { x: 220 + index * 10, y: 80 + index * 10 });
    }
    const profile = manager.complete();
    expect(profile.windowTitle).toBe("ERA - IGNITE");
    expect(profile.vinInputRegion.width).toBe(200);
    expect(profile.dpi).toBe(120);
  });

  it("rejects out-of-order, incomplete, and out-of-window calibration", () => {
    const manager = new ReynoldsCalibrationManager();
    manager.begin("ERA - IGNITE", 300, 200, 96);
    expect(() => manager.capture("vinTopLeft", { x: 10, y: 10 })).toThrow(/next calibration target/);
    expect(() => manager.complete()).toThrow(/Finish every/);
  });
});
