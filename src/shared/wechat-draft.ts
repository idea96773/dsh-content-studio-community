import { z } from 'zod';
import { AccountId } from './accounts';

const account = z.strictObject({account_id:AccountId});
const article = account.extend({articleId:z.string().min(1).max(160)});
const appId = z.string().regex(/^wx[a-f0-9]{16}$/, '请填写公众号 AppID');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const target = article.extend({appId});
export const wechatDraftCommands = {
  'wechatDraft/status':article,
  'wechatDraft/configure':account.extend({appId,secret:z.string().regex(/^[a-zA-Z0-9]{32}$/, '请填写 32 位 AppSecret')}),
  'wechatDraft/diagnose':target,
  'wechatDraft/send':target.extend({sourceVersion:digest, expectedLayoutRevision:z.number().int().positive(), artifactHash:digest, coverKey:digest}),
  'wechatDraft/reconcile':target.extend({attemptId:z.uuid(),mediaId:z.string().trim().max(256).optional()}),
  'wechatDraft/confirmAbsent':target.extend({attemptId:z.uuid(),checkedInConsole:z.literal(true)}),
} as const;
export type WechatDraftMethod = keyof typeof wechatDraftCommands;
export const wechatCrop = z.strictObject({ratio:z.string(),x1:z.string(),y1:z.string(),x2:z.string(),y2:z.string()});
export const wechatDraftAttempt = z.strictObject({
  id:z.uuid(), account_id:AccountId, articleId:z.string(), appId, sourceVersion:digest, layoutRevision:z.number().int(),
  artifactHash:digest,coverKey:digest, platformHash:digest, thumbMediaId:z.string(), mediaId:z.string().optional(),
  images:z.array(z.strictObject({ref:z.string(),sha256:digest})),
  crops:z.array(wechatCrop), cropReadback:z.enum(['matched','not-returned']).optional(),
  state:z.enum(['uncertain','created','verified','rejected','absent']), at:z.iso.datetime(),
});
export type DraftAttempt = z.infer<typeof wechatDraftAttempt>;
export interface WechatDraftStatus {
  appId:string; configured:boolean; coverKey:string; independent:boolean; hasCover:boolean; attempt?:DraftAttempt;
}
