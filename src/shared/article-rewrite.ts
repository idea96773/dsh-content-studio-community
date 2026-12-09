import { z } from 'zod';
import { ArticleDetailSchema } from './view-schemas';

const articleId = z.string().min(1);
const version = z.string().min(1);
const fields = {
  text: z.string().min(1).max(8000),
  instruction: z.string().trim().min(1).max(200),
  title: z.string().max(200).optional(),
};
const range = { from: z.number().int().nonnegative(), to: z.number().int().positive() };
export const generateRewrite = z.strictObject({
  action: z.literal('generate'), articleId, expectedUpdatedAt: version, ...range, ...fields,
});
const decision = {
  articleId, candidateId: z.uuid(), expectedUpdatedAt: version,
};
export const rewriteDecision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('apply'), ...decision, reviewedFacts: z.boolean().optional(), mode:z.literal('pending-external-review').optional() }),
  z.strictObject({ action: z.literal('reject'), ...decision }),
  z.strictObject({ action: z.literal('undo'), ...decision }),
]);

export const rewriteCandidate = z.strictObject({
  candidateId: z.uuid(), articleId, accountId: z.string().nullable(), expectedUpdatedAt: version, ...range,
  original: fields.text, text: z.string().min(1).max(16000).refine(value => !!value.trim()), factGuardWarnings: z.array(z.string()),
});
export const storedRewrite = rewriteCandidate.extend({
  sourceProvider:z.string().optional(), createdAt: version, state: z.enum(['pending', 'applied', 'rejected', 'undone']),
  appliedAt: version.optional(), rejectedAt: version.optional(), undoneAt: version.optional(),
  reviewedFacts: z.boolean().optional(),
});
const auditEntry = storedRewrite.omit({original:true, text:true, factGuardWarnings:true}).extend({warnings: z.number().int().nonnegative()});
export const rewriteHistory = z.strictObject({entries: z.array(auditEntry)});
export const rewriteReceipt = z.strictObject({
  candidateId: z.uuid(), state: z.enum(['applied', 'rejected', 'undone']), article: ArticleDetailSchema,
});
export const articleRewriteContract = {
  request: z.union([generateRewrite, rewriteDecision, z.strictObject({action:z.literal('history'), articleId}),
    z.strictObject({ articleId: articleId.optional(), ...fields })]),
  response: z.union([rewriteCandidate, rewriteReceipt, rewriteHistory, z.strictObject({ text: z.string().min(1).max(16000) })]),
};
export type GenerateRewrite = z.infer<typeof generateRewrite>;
export type RewriteDecision = z.infer<typeof rewriteDecision>;
export type RewriteCandidate = z.infer<typeof rewriteCandidate>;
export type RewriteReceipt = z.infer<typeof rewriteReceipt>;
export type RewriteHistory = z.infer<typeof rewriteHistory>;
export type StoredRewrite = z.infer<typeof storedRewrite>;
