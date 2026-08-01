import { z } from "zod";

const pointSchema = z.object({ x: z.number().finite().min(0), y: z.number().finite().min(0) }).strict();
const rectSchema = pointSchema.extend({ width: z.number().finite().positive(), height: z.number().finite().positive() }).strict();

export const screenProfileSchema = z.object({
  id: z.string().min(1).max(100),
  discoveredAt: z.string().datetime(),
  source: z.literal("automatic"),
  vinLocator: z.enum(["accessibility", "visual-anchor"]),
  confidence: z.number().min(0).max(1),
  windowTitle: z.string().min(1).max(500),
  clientWidth: z.number().int().positive().max(20_000),
  clientHeight: z.number().int().positive().max(20_000),
  dpi: z.number().int().min(72).max(768),
  connectionRegion: rectSchema,
  pageTitleRegion: rectSchema,
  vinInputRegion: rectSchema,
  vinClickPoint: pointSchema,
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
  screenProfile: screenProfileSchema.optional(),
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
export const outputKindSchema = z.enum(["workbook", "folder", "audit"]);
