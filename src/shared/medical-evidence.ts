import { z } from 'zod';

const positive = z.number().int().positive();
export const evidenceRef = z.strictObject({
  id: z.uuid(), version: positive, paragraph: positive,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/), revision: positive,
});
export const evidenceClaim = z.strictObject({
  id: z.uuid(), quote: z.string().trim().min(1).max(4000), paragraph: positive,
  refs: z.array(evidenceRef).max(12).refine(refs =>
    new Set(refs.map(r => [r.id,r.version,r.paragraph].join('/'))).size === refs.length, '重复的来源段落'),
  decision: z.enum(['pending','verified','changes','judgment']), note: z.string().trim().max(4000),
}).refine(c => !['changes','judgment'].includes(c.decision) || !!c.note, '请填写修改或人工判断意见')
  .refine(c => c.decision !== 'verified' || c.refs.length < 2 || !!c.note, '多处来源需说明其适用范围与一致性');
export const evidenceClaims = z.array(evidenceClaim).max(100)
  .refine(rows => new Set(rows.map(c => c.id)).size === rows.length, '重复的主张编号');
export const evidenceSnapshot = z.strictObject({
  sourceVersion: z.string().regex(/^[a-f0-9]{64}$/), claims: evidenceClaims, revision: positive.optional(),
});
export type EvidenceClaim = z.infer<typeof evidenceClaim>;
export type EvidenceRef = z.infer<typeof evidenceRef>;
export type EvidenceSnapshot = z.infer<typeof evidenceSnapshot>;
export type EvidenceState = {
  id: string; state: EvidenceClaim['decision'] | 'stale' | 'unavailable'; reason: string;
};

// Positions are one-based in the UI and RPC. Preserve internal line breaks of a Markdown paragraph.
export function evidenceParagraphs(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split(/\n[\t ]*\n/).map(p => p.trim()).filter(Boolean);
}
