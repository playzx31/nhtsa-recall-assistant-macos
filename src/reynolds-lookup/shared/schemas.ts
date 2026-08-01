import { z } from "zod";
import { CALIBRATION_STEPS } from "./contracts";

const pointSchema = z.object({ x: z.number().finite().min(0), y: z.number().finite().min(0) }).strict();
const rectSchema = pointSchema.extend({ width: z.number().finite().positive(), height: z.number().finite().positive() }).strict();

export const calibrationProfileSchema = z.object({
  id: z.string().min(1).max(100),
  createdAt: z.string().datetime(),
  windowTitle: z.string().min(1).max(500),
  clientWidth: z.number().int().positive().max(20_000),
  clientHeight: z.number().int().positive().max(20_000),
  dpi: z.number().int().min(72).max(768),
  connectionRegion: rectSchema,
  pageTitleRegion: rectSchema,
  vinInputRegion: rectSchema,
  resultsRegion: rectSchema,
  phoneHeaderRegion: rectSchema,
  phoneDataRegion: rectSchema,
}).strict();

export const reynoldsSettingsSchema = z.object({
  outputDirectory: z.string().max(1_024),
  sheetName: z.string().max(128),
  overwriteExisting: z.boolean(),
  pollIntervalMs: z.number().int().min(400).max(2_000),
  resultTimeoutMs: z.number().int().min(10_000).max(120_000),
  stableConfirmations: z.number().int().min(2).max(5),
  maximumVinEntryRetries: z.number().int().min(1).max(3),
  minimumOcrConfidence: z.number().min(50).max(99),
  multipleResultsPolicy: z.literal("first-confident"),
  calibration: calibrationProfileSchema.optional(),
}).strict();

export const startReynoldsJobSchema = z.object({
  workbookPath: z.string().min(1).max(1_024).refine((value) => value.toLowerCase().endsWith(".xlsx"), "Only .xlsx workbooks are supported."),
  sheetName: z.string().min(1).max(128),
  outputDirectory: z.string().min(1).max(1_024),
  mode: z.enum(["one", "five", "full"]),
  overwriteExisting: z.boolean(),
}).strict();

export const workbookPathSchema = z.string().min(1).max(1_024).refine((value) => value.toLowerCase().endsWith(".xlsx"), "Only .xlsx workbooks are supported.");
export const outputDirectorySchema = z.string().max(1_024);
export const calibrationStepSchema = z.enum(CALIBRATION_STEPS as [typeof CALIBRATION_STEPS[number], ...typeof CALIBRATION_STEPS[number][]]);
export const outputKindSchema = z.enum(["workbook", "folder", "audit"]);
