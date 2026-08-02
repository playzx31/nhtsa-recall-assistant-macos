import { describe, expect, it } from "vitest";
import { analyzePhonePasses, maskPhone, normalizePhoneCandidate, phoneCandidates } from "../../src/reynolds-lookup/shared/phone";
import { canTransition, ReynoldsActionBudget, ReynoldsStateMachine } from "../../src/reynolds-lookup/shared/state-machine";
import { visualFingerprint } from "../../src/reynolds-lookup/shared/fingerprint";
import { reynoldsSettingsSchema, screenProfileSchema, startReynoldsJobSchema } from "../../src/reynolds-lookup/shared/schemas";
import { classifyReynoldsResultsText, hasVerifiedVinRecognition, partitionReynoldsResumeErrors, reynoldsResultsHeaderBand, reynoldsVinTextRegion, verifyEnteredVin, VIN_SETTLE_SCHEDULE_MS } from "../../src/reynolds-lookup/main/job-engine";
import { acquireVerifiedForeground } from "../../src/reynolds-lookup/main/screen-driver";

describe("Reynolds safety rules", () => {
  it("enforces valid state transitions and blocks direct writes", () => {
    const machine = new ReynoldsStateMachine("READY");
    expect(machine.transition("PREFLIGHT")).toBe("PREFLIGHT");
    expect(() => machine.transition("WRITE_PHONE")).toThrow(/Unsafe Reynolds state transition/);
    expect(canTransition("VERIFY_WORKBOOK_ROW", "WRITE_PHONE")).toBe(true);
  });

  it("never retries after a confirmed no-record or found-without-phone result", () => {
    expect(canTransition("NO_RECORD", "RETRY_SEARCH")).toBe(false);
    expect(canTransition("FOUND_NO_PHONE", "RETRY_SEARCH")).toBe(false);
  });

  it("permits exactly one normal Search and at most one exceptional retry", () => {
    const budget = new ReynoldsActionBudget();
    expect(budget.recordSearch()).toBe(1);
    expect(() => budget.recordSearch()).toThrow(/exactly one Search|exhausted/);
    expect(budget.recordSearch(true)).toBe(2);
    expect(() => budget.recordSearch(true)).toThrow(/exhausted/);
  });

  it("blocks every click target except the automatically located VIN field and Search control", () => {
    const budget = new ReynoldsActionBudget();
    expect(() => budget.assertClickTarget("vin")).not.toThrow();
    expect(() => budget.assertClickTarget("search")).not.toThrow();
    for (const target of ["results", "phone", "other"] as const) expect(() => budget.assertClickTarget(target)).toThrow(/Blocked forbidden Reynolds click/);
  });

  it("detects stale and changed screen fingerprints deterministically", () => {
    const oldResult = visualFingerprint(Buffer.from("old result"));
    expect(visualFingerprint(Buffer.from("old result"))).toBe(oldResult);
    expect(visualFingerprint(Buffer.from("new result"))).not.toBe(oldResult);
  });

  it("validates Phone from the full results-grid text without requiring a tiny header-only OCR pass", () => {
    expect(classifyReynoldsResultsText("Name ID Name Address City/State Phone Type Zip Code Email")).toBe("result-grid");
    expect(classifyReynoldsResultsText("Name ID Name Address City/State Type Zip Code Email")).toBe("result-grid");
    expect(classifyReynoldsResultsText("No records were found that match the search criteria.")).toBe("no-record");
    expect(classifyReynoldsResultsText("Loading customer results")).toBe("loading");
    expect(classifyReynoldsResultsText("Search Criteria VIN License Stock")).toBe("unknown");
  });

  it("reverifies the wide results header without scanning the tall blank results pane", () => {
    const profile = { resultsRegion: { x: 20, y: 300, width: 1200, height: 400 } } as Parameters<typeof reynoldsResultsHeaderBand>[0];
    expect(reynoldsResultsHeaderBand(profile)).toEqual({ x: 20, y: 300, width: 1200, height: 72 });
  });

  it("reads VIN text inside the input border while keeping the crop within the verified field", () => {
    const profile = { vinInputRegion: { x: 811, y: 171, width: 231, height: 30 } } as Parameters<typeof reynoldsVinTextRegion>[0];
    expect(reynoldsVinTextRegion(profile)).toEqual({ x: 817, y: 174, width: 219, height: 24 });
  });

  it("accepts one high-confidence exact VIN or two independent exact reads, never one low-confidence guess", () => {
    const vin = "1FTFX1EF7HKE23408";
    expect(hasVerifiedVinRecognition(vin, [{ text: vin, confidence: 89 }])).toBe(true);
    expect(hasVerifiedVinRecognition(vin, [{ text: vin, confidence: 3 }])).toBe(false);
    expect(hasVerifiedVinRecognition(vin, [{ text: vin, confidence: 3 }, { text: vin, confidence: 0 }])).toBe(true);
    expect(hasVerifiedVinRecognition(vin, [{ text: vin, confidence: 3 }, { text: "1FTFX1EF7HKE23409", confidence: 99 }])).toBe(false);
  });

  it("waits through a delayed Reynolds field update before accepting its exact accessible value", async () => {
    const waits: number[] = [];
    let reads = 0;
    const verified = await verifyEnteredVin("1FTFX1EF7HKE23408", {
      wait: async (milliseconds) => { waits.push(milliseconds); },
      readAccessibleValue: async () => (++reads >= 2 ? "1FTFX1EF7HKE23408" : ""),
      readOcr: async () => ({ text: "", confidence: 0 }),
    });
    expect(verified).toBe(true);
    expect(waits).toEqual(VIN_SETTLE_SCHEDULE_MS.slice(0, 3));
  });

  it("uses multiple settled OCR frames when a remote Reynolds field has no accessibility value", async () => {
    const samples = [
      { text: "", confidence: 0 },
      { text: "1FTFX1EF7HKE23408", confidence: 3 },
      { text: "1FTFX1EF7HKE23408", confidence: 0 },
    ];
    let reads = 0;
    const verified = await verifyEnteredVin("1FTFX1EF7HKE23408", {
      wait: async () => undefined,
      readAccessibleValue: async () => undefined,
      readOcr: async () => samples[reads++] ?? { text: "", confidence: 0 },
    });
    expect(verified).toBe(true);
    expect(reads).toBe(3);
  });

  it("never accepts a different VIN even after the complete settle window", async () => {
    let ocrReads = 0;
    const verified = await verifyEnteredVin("1FTFX1EF7HKE23408", {
      wait: async () => undefined,
      readAccessibleValue: async () => "1FTFX1EF7HKE23409",
      readOcr: async () => ({ text: ++ocrReads % 2 ? "1FTFX1EF7HKE23409" : "", confidence: 99 }),
    });
    expect(verified).toBe(false);
    expect(ocrReads).toBe(VIN_SETTLE_SCHEDULE_MS.length);
  });

  it("keeps input on Reynolds when it is already the exact foreground window", async () => {
    let focusRequests = 0;
    const verified = await acquireVerifiedForeground(123, {
      activeHandle: async () => 123,
      requestForeground: async () => { focusRequests += 1; },
      wait: async () => undefined,
    });
    expect(verified).toBe(true);
    expect(focusRequests).toBe(0);
  });

  it("reclaims and verifies the exact Reynolds window after a transient app-focus handoff", async () => {
    const activeHandles = [456, 456, 123];
    let focusRequests = 0;
    const verified = await acquireVerifiedForeground(123, {
      activeHandle: async () => activeHandles.shift() ?? 123,
      requestForeground: async () => { focusRequests += 1; },
      wait: async () => undefined,
    });
    expect(verified).toBe(true);
    expect(focusRequests).toBe(1);
  });

  it("still blocks all input when the exact Reynolds window cannot be verified", async () => {
    let checks = 0;
    const verified = await acquireVerifiedForeground(123, {
      activeHandle: async () => { checks += 1; return 456; },
      requestForeground: async () => undefined,
      wait: async () => undefined,
    }, 3);
    expect(verified).toBe(false);
    expect(checks).toBe(4);
  });

  it("requeues only rows proven to have sent zero Searches", () => {
    const base = { maskedVin: "1FTF*********3408", status: "ERROR" as const, reason: "test", timestamp: new Date().toISOString() };
    const result = partitionReynoldsResumeErrors([
      { ...base, row: 2, searchTriggerCount: 0 },
      { ...base, row: 3, searchTriggerCount: 1 },
      { ...base, row: 4, searchTriggerCount: 2 },
    ]);
    expect(result.retryable.map((item) => item.row)).toEqual([2]);
    expect(result.retained.map((item) => item.row)).toEqual([3, 4]);
  });
});

describe("local phone parsing", () => {
  it("removes phone-type markers and formatting without guessing", () => {
    expect(normalizePhoneCandidate("(H) (586) 555-0123")).toBe("5865550123");
    expect(normalizePhoneCandidate("(M) 586.555.0144")).toBe("5865550144");
    expect(normalizePhoneCandidate("(C) +1 586 555 0199")).toBe("5865550199");
    expect(normalizePhoneCandidate("(H) (586) 55S-0123")).toBeNull();
    expect(maskPhone("5865550123")).toBe("(***) ***-0123");
  });

  it("preserves first-seen visual row order for multiple results", () => {
    expect(phoneCandidates("(H) (586) 555-0123\n(M) (248) 555-0144")).toEqual(["5865550123", "2485550144"]);
    const result = analyzePhonePasses([
      { text: "(H) (586) 555-0123\n(M) (248) 555-0144", confidence: 95 },
      { text: "(H) (586) 555-0123\n(M) (248) 555-0144", confidence: 93 },
    ], 80);
    expect(result).toMatchObject({ status: "MULTIPLE_RESULTS", phone: "5865550123", visualRowIndex: 1 });
  });

  it("rejects low-confidence and disagreeing recognition passes", () => {
    expect(analyzePhonePasses([{ text: "(586) 555-0123", confidence: 60 }, { text: "(586) 555-0123", confidence: 62 }], 80).status).toBe("PHONE_UNREADABLE");
    expect(analyzePhonePasses([{ text: "(586) 555-0123", confidence: 95 }, { text: "(586) 555-0128", confidence: 95 }], 80).status).toBe("PHONE_AMBIGUOUS");
  });

  it("returns FOUND_NO_PHONE only when both stable phone crops are blank", () => {
    expect(analyzePhonePasses([{ text: "", confidence: 100 }, { text: "   ", confidence: 100 }], 80).status).toBe("FOUND_NO_PHONE");
  });
});

describe("strict IPC input schemas", () => {
  const profile = { id: "profile-1", discoveredAt: new Date().toISOString(), source: "automatic" as const, vinLocator: "accessibility" as const, confidence: 0.95, windowTitle: "ERA - IGNITE", clientWidth: 1400, clientHeight: 900, dpi: 120, connectionRegion: { x: 10, y: 10, width: 200, height: 40 }, pageTitleRegion: { x: 10, y: 60, width: 300, height: 40 }, vinInputRegion: { x: 500, y: 200, width: 200, height: 30 }, vinClickPoint: { x: 600, y: 215 }, resultsRegion: { x: 20, y: 300, width: 1200, height: 400 }, phoneHeaderRegion: { x: 700, y: 310, width: 120, height: 30 }, phoneDataRegion: { x: 700, y: 345, width: 120, height: 220 } };
  it("accepts bounded settings and rejects unknown renderer fields", () => {
    const settings = { outputDirectory: "C:\\Output", sheetName: "Sheet1", overwriteExisting: false, pollIntervalMs: 650, resultTimeoutMs: 30_000, stableConfirmations: 3, maximumVinEntryRetries: 2, minimumOcrConfidence: 80, multipleResultsPolicy: "first-confident", screenProfile: profile };
    expect(reynoldsSettingsSchema.parse(settings).screenProfile?.id).toBe("profile-1");
    expect(() => reynoldsSettingsSchema.parse({ ...settings, arbitraryCommand: "click results" })).toThrow();
  });
  it("rejects unsupported workbook formats and unknown start fields", () => {
    expect(() => startReynoldsJobSchema.parse({ workbookPath: "input.xls", sheetName: "Sheet1", outputDirectory: "C:\\Output", mode: "one", overwriteExisting: false })).toThrow(/xlsx/);
    expect(() => startReynoldsJobSchema.parse({ workbookPath: "input.xlsx", sheetName: "Sheet1", outputDirectory: "C:\\Output", mode: "one", overwriteExisting: false, clickRow: true })).toThrow();
  });
  it("requires every automatically discovered rectangle to remain finite and positive", () => {
    expect(screenProfileSchema.parse(profile).vinInputRegion.width).toBe(200);
    expect(() => screenProfileSchema.parse({ ...profile, phoneDataRegion: { x: 0, y: 0, width: 0, height: 20 } })).toThrow();
  });
});
