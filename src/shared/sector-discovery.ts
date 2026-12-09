import { z } from 'zod';
import { AccountId } from './accounts';

export const sectorScope = z.strictObject({ account_id: AccountId });
export const sources = ['zhihu_search', 'global_search'] as const;
export const sorts = ['relevance', 'votes', 'comments', 'edited', 'created'] as const;
export const platforms = [
  'all',
  'toutiao.com',
  'news.qq.com',
  'www.sohu.com',
  'www.163.com',
  'health.baidu.com',
  'www.dxy.cn',
] as const;
export const windowSchema = z.number().int().min(0).max(365);
export const querySpec = z
  .strictObject({
    source: z.enum(sources),
    query: z.string().trim().min(1).max(128),
    host: z.union([
      z.literal('all'),
      z
        .string()
        .max(253)
        .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
        .refine(
          (h) => !/(^|\.)(zhihu\.com|local|localhost|internal|invalid|test|arpa)$/.test(h),
          '请输入公开站点域名',
        ),
    ]),
    days: windowSchema,
    sort: z.enum(sorts),
    count: z.number().int().min(1).max(20),
  })
  .superRefine((v, ctx) => {
    if (v.source === 'zhihu_search' && (v.host !== 'all' || v.count > 10))
      ctx.addIssue({ code: 'custom', message: '站内检索最多 10 条，不支持域名条件' });
    if (v.source === 'global_search' && v.sort !== 'relevance')
      ctx.addIssue({ code: 'custom', message: '全网搜索仅支持默认排序' });
    if (v.source === 'zhihu_search' && v.days && !['created', 'relevance'].includes(v.sort))
      ctx.addIssue({ code: 'custom', message: '创建时间过滤请选创建时间或默认排序' });
  });
export type SectorQuery = z.infer<typeof querySpec>;
export const pools = ['zhihu_search', 'global_search', 'question_discovery'] as const;
export type Pool = (typeof pools)[number];
export interface Quota {
  total: number;
  used: number;
  remaining: number;
}
export type Quotas = Record<Pool, Quota | null>;
export const sectorAuthCommands = {
  'sector/status': sectorScope,
  'sector/key': sectorScope.extend({
    secret: z
      .string()
      .trim()
      .regex(/^[!-~]{8,512}$/),
  }),
  'sector/quota': sectorScope,
};
