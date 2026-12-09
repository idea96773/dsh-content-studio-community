import { z } from 'zod';

export const manuscriptRevision = z.strictObject({
  number: z.number().int().positive(),
  at: z.string(),
  kind: z.enum(['baseline', 'import', 'generated', 'edit', 'restore']),
  signed: z.boolean(), signedVersion: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  title: z.string(), digest: z.string(), theme: z.string(), markdown: z.string(),
});
export const manuscriptHistory = z.strictObject({
  current: z.number().int().positive(), updatedAt: z.string(), versions: z.array(manuscriptRevision),
});
export type ManuscriptRevision = z.infer<typeof manuscriptRevision>;
export type ManuscriptHistory = z.infer<typeof manuscriptHistory>;
