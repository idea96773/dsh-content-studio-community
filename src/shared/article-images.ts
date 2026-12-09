import { z } from 'zod';

export const articleImageAsset = z.strictObject({
  ref: z.string(),
  origin: z.enum(['library', 'attachment', 'generated', 'external']),
  resolved: z.boolean(),
  bytes: z.number().int().nonnegative().optional(),
  mime: z.string().optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  visualAllowed: z.boolean().optional(),
});
export type ArticleImageAsset = z.infer<typeof articleImageAsset>;

export const articleImageSummary = z.strictObject({
  totalReferenced: z.number().int().nonnegative(),
  resolvedCount: z.number().int().nonnegative(),
  missingRefs: z.array(z.string()),
  totalBase64EstimateBytes: z.number().int().nonnegative(),
});
export type ArticleImageSummary = z.infer<typeof articleImageSummary>;
export type ImageFile = { filename: string; mime: string; base64: string };
