import { z } from 'zod';
export const renderHealthSchema = z.strictObject({
  base64ImageCount: z.number().int().nonnegative(), base64TotalBytes: z.number().int().nonnegative(),
  externalImageCount: z.number().int().nonnegative(), externalLinkCount: z.number().int().nonnegative(),
  lintErrors: z.array(z.string()), lintWarnings: z.array(z.string()),
});
export type RenderHealth = z.infer<typeof renderHealthSchema>;
