import { writableLayout, type AppliedLayout } from './article-layout';
import { z } from 'zod';
import { evidenceSnapshot, evidenceClaims, type EvidenceState } from './medical-evidence';
import { AccountId } from './accounts';
import type { ArticleDetail } from './contract';
import type { ArticleImageAsset } from './article-images';
import type { RenderHealth } from './render-health';

export const platforms = ['wechat', 'toutiao', 'zhihu', 'xhs'] as const;
export const platformNames = { wechat: '微信公众号', toutiao: '今日头条', zhihu: '知乎', xhs: '小红书' };
export type Platform = typeof platforms[number];
const platform = z.enum(platforms);
const version = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().nonnegative();
const scope = z.strictObject({ account_id: AccountId });
const identity = scope.extend({ articleId: z.string().min(1).max(200) });
const write = identity.extend({ revision, sourceVersion: version });
const short = z.string().trim().min(1).max(200);
const text = z.string().trim().min(1).max(4000);
export const reviewChecks = {
  title: '标题承诺与正文一致', evidence: '逐条核对数字、引文及适用范围',
  privacy: '已排查隐私和未授权素材', originality: '已核对重复表达与账号规范',
};
const checks = z.strictObject({ title: z.boolean(), evidence: z.boolean(), privacy: z.boolean(), originality: z.boolean() });
const claim = z.strictObject({ claim: text, source: text });
export const reviewFields = z.strictObject({
  decision: z.enum(['approved', 'changes', 'judgment']), reviewer: short,
  medicalSigned: z.boolean(), checks, claims: z.array(claim).max(100), note: z.string().trim().max(4000),
});
export type ReviewFields = z.infer<typeof reviewFields>;
export const allowsOriginalLink = (value: Platform) => value === 'toutiao' || value === 'zhihu';
function wechatLink(value: string) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.origin === 'https://mp.weixin.qq.com' && !url.username && !url.password &&
      !/[\s<>]/.test(value) &&
      (/^\/s\/[\w-]+\/?$/.test(url.pathname) || (url.pathname === '/s' && !!url.searchParams.get('__biz') && !!url.searchParams.get('mid')));
  } catch { return false; }
}
export const draftFields = z.strictObject({
  title: z.string().trim().min(1).max(500), body: z.string().trim().min(1).max(500_000),
  tags: z.array(z.string().trim().min(1).max(80)).max(20),
  originalLink: z.string().trim().max(2048).refine(wechatLink, '请使用有效的微信公众号文章 HTTPS 链接'),
});
export type DraftFields = z.infer<typeof draftFields>;
const draft = draftFields.extend({
  platform, sourceVersion: version, revision: z.number().int().positive(), reviewedBy: z.string(), reviewedAt: z.string(),
});
const candidate = draftFields.extend({ id: z.uuid(), platform, sourceVersion: version, createdAt: z.iso.datetime() });
export type DeliveryDraft = z.infer<typeof draft>;
const signed = reviewFields.extend({ evidence: evidenceSnapshot.optional(), sourceVersion: version, signedAt: z.iso.datetime() });
export const metricNames = { impressions: '曝光', reads: '阅读', likes: '点赞', saves: '收藏', shares: '转发', follows: '新增关注' };
export type MetricName = keyof typeof metricNames;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional();
export const feedbackFields = z.strictObject({
  platform, editionId: z.uuid().nullable(), channel: short, source: short, metricBasis: short.optional(),
  publishedAt: z.iso.datetime(), observedAt: z.iso.datetime(), window: short,
  metrics: z.strictObject({ impressions: count, reads: count, likes: count, saves: count, shares: count, follows: count }),
  cost: z.number().nonnegative().max(1e9).optional(), note: z.string().trim().max(2000),
}).refine(f => Date.parse(f.observedAt) >= Date.parse(f.publishedAt), '统计时间应晚于或等于实际发布时间')
  .refine(f => Object.values(f.metrics).some(value => value !== undefined), '请至少填写一项实测指标');
export type FeedbackFields = z.infer<typeof feedbackFields>;
const edition = z.strictObject({
  id: z.uuid(), platform, title: z.string(), sourceVersion: version, draftRevision: revision, createdAt: z.iso.datetime(),
  imageSha256:z.array(version).optional(), signedAt:z.iso.datetime().optional(), evidenceRevision: revision.optional(), layoutRevision: revision.optional(), artifactHash: version.optional(),
});
const feedback = z.strictObject({
  id: z.uuid(), fields: feedbackFields, sourceVersion: version, title: z.string(), recordedAt: z.iso.datetime(),
});
const pendingReceipt = z.strictObject({
  mode: z.literal('pending-external-review'), format: z.enum(['html','clipboard']),
  sourceVersion: version, layoutRevision: revision, artifactHash: version, imageSha256: z.array(version),
  missingImages: revision, evidenceRevision: revision.optional(), createdAt: z.iso.datetime(),
});
const pendingOutputRequest = identity.extend({
  sourceVersion: version, expectedLayoutRevision: revision, format: z.enum(['preview','html','clipboard']),
});
export type PendingOutputRequest = z.infer<typeof pendingOutputRequest>;
export type PendingOutputReceipt = z.infer<typeof pendingReceipt>;
export const deliveryRecord = z.strictObject({
  account_id: AccountId, articleId: z.string(), revision, reviews: z.array(signed),
  pendingOutputs: z.array(pendingReceipt).optional(),
  outputs: z.array(z.strictObject({sourceVersion:version,layoutRevision:revision,artifactHash:version,signedAt:z.iso.datetime(),imageSha256:z.array(version),createdAt:z.iso.datetime(),format:z.enum(['clipboard','html'])})).optional(),
  evidence: evidenceSnapshot.optional(),
  evidenceHistory: z.array(z.strictObject({ at: z.iso.datetime(), snapshot: evidenceSnapshot })).optional(),
  drafts: z.array(draft).max(4), candidates: z.array(candidate).max(4).default([]), editions: z.array(edition), feedback: z.array(feedback), mutation: z.string(),
});
export type DeliveryRecord = z.infer<typeof deliveryRecord>;
export type ReviewState = 'pending' | 'approved' | 'changes' | 'judgment' | 'stale' | 'blocked';
export type DeliveryList = {items: {id: string; title: string; sourceVersion: string; reviewState: ReviewState; approved: boolean; versionNumber?:number; layoutRevision?:number; visualAllowed?: boolean; visualRestriction?: 'visual' | 'source'}[]};
export type DeliveryView = Omit<DeliveryRecord, 'mutation'> & {
  article: Pick<ArticleDetail, 'id' | 'title' | 'digest' | 'markdown' | 'theme'>;
  layout?: AppliedLayout;
  statusSummary?: { versionNumber:number; localProof:true; reviewState:ReviewState; appliedLayout:boolean; layoutRevision:number;
    localOutputCurrent:boolean; platformReceipt:'unverified'|'historical'|'draft-received'; requiresMedicalEvidence?:boolean; verifiedEvidenceCount:number };
  sourceVersion: string; approved: boolean; reviewState: ReviewState;
  evidenceStates?: EvidenceState[];
  findings: {label: string; excerpt: string}[];
};
export type DeliveryFile = { filename: string; content: string; mime: string; view: DeliveryView };
export type PendingLayoutOutput = {
  mode: 'pending-external-review'; html: string; metrics: RenderHealth; sourceVersion: string; layoutRevision: number;
  artifactHash: string; imageAssets: ArticleImageAsset[]; missingImages: number; findings: DeliveryView['findings'];
  evidenceStates: EvidenceState[]; receipt?: PendingOutputReceipt;
};
const performanceDays = z.union([z.literal(30), z.literal(90), z.literal(0)]);
export const performanceQuery = scope.extend({ platform: z.union([platform,z.literal('all')]), days: performanceDays, window: short.optional() });
export type PerformanceRow = {
  articleId: string; sourceVersion: string; editionId: string | null; draftRevision?: number;
  title: string; publishedAt: string; observedAt: string; source: string; channel: string;
  reads?: number; saves?: number;
};
export type PerformanceResult = {
  windows: string[]; window: string; rows: PerformanceRow[]; total: number;
  reads: {sum: string; reported: number}; saves: {sum: string; reported: number};
};
export type ObservationRow = PerformanceRow & {
  id: string; metrics: FeedbackFields['metrics'];
};
export type PerformanceGroup = Omit<PerformanceResult, 'rows'> & {
  key: string; platform: Platform; channel: string; basis: string; rows: ObservationRow[];
  articleCount: number; totals: Record<MetricName, {sum: string; reported: number}>;
};
export type PerformanceOverview = { groups: PerformanceGroup[] };
export type PerformanceComparison = {
  article: {id: string; title: string};
  groups: (PerformanceGroup & { change: Partial<Record<MetricName, number>> })[];
};
export const deliveryCommands = {
  'delivery/performance': performanceQuery,
  'delivery/performanceCompare': identity.extend({days: performanceDays}),
  'delivery/list': scope.extend({ purpose: z.enum(['deliver', 'visual', 'image']).optional() }), 'delivery/read': identity.extend({ purpose: z.enum(['deliver', 'visual', 'image']).optional() }),
  'delivery/applyLayout': identity.extend({sourceVersion:version,expectedLayoutRevision:revision,options:writableLayout,
    mode:z.literal('pending-external-review').optional()}),
  'delivery/layoutOutput': identity.extend({sourceVersion:version,expectedLayoutRevision:revision,format:z.enum(['clipboard','html'])}),
  'delivery/pendingImages': pendingOutputRequest.omit({format:true}),
  'delivery/pendingOutput': pendingOutputRequest,
  'delivery/visualPreview': identity.extend({ sourceVersion: version, theme: short,
    fontSize: z.number().min(12).max(32), lineHeight: z.number().min(1).max(3) }),
  'delivery/exportImages': identity.extend({ sourceVersion: version, expectedLayoutRevision: revision.optional() }),
  'delivery/saveEvidence': write.extend({ claims: evidenceClaims }),
  'delivery/review': write.extend({ fields: reviewFields }),
  'delivery/derive': write.extend({ platform }),
  'delivery/rewrite': write.extend({ platform, consent: z.literal(true) }),
  'delivery/adopt': write.extend({ platform, candidateId: z.uuid() }),
  'delivery/saveDraft': write.extend({ platform, fields: draftFields }),
  'delivery/approveDraft': write.extend({ platform, reviewer: short, checked: z.literal(true) }),
  'delivery/export': write.extend({ platform, format: z.enum(['markdown', 'html']),expectedLayoutRevision:revision.optional() }),
  'delivery/feedback': write.extend({ fields: feedbackFields }),
  'delivery/importFeedback': write.extend({ rows: z.array(feedbackFields).min(1).max(300) }),
};
export type DeliveryMethod = keyof typeof deliveryCommands;
