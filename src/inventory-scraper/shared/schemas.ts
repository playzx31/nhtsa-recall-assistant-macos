import { z } from "zod";

export const inventoryOptionsSchema = z.object({
  includeNew: z.boolean(),
  includeUsed: z.boolean(),
  maximumMinutesPerSite: z.number().int().min(1).max(60),
  retryFailedSites: z.boolean(),
}).refine((value) => value.includeNew || value.includeUsed, { message: "Select new inventory, used inventory, or both." });

export const submittedWebsiteSchema = z.object({
  id: z.string().min(1).max(100),
  originalUrl: z.string().min(1).max(2_048),
  normalizedUrl: z.string().url().max(2_048),
  hostname: z.string().min(1).max(253),
  domainDuplicate: z.boolean(),
  warnings: z.array(z.string().max(500)).max(10),
});

export const startInventoryJobSchema = z.object({
  websites: z.array(submittedWebsiteSchema).min(1).max(100),
  options: inventoryOptionsSchema,
});

export const inventoryRendererSettingsSchema = inventoryOptionsSchema.extend({
  outputFileName: z.string().trim().min(1).max(180),
});

export const websiteValuesSchema = z.array(z.string().max(2_048)).max(250);
export const inventorySiteIdSchema = z.string().min(1).max(100);
export const inventoryVinSchema = z.string().length(17);
export const inventoryFileNameSchema = z.string().trim().min(1).max(180);
