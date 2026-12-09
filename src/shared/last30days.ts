import { z } from 'zod';
import { AccountId } from './accounts';

export const LAST30DAYS_PLATFORMS = [
  'weibo',
  'xiaohongshu',
  'bilibili',
  'zhihu',
  'douyin',
  'wechat',
  'baidu',
  'toutiao',
] as const;

export type Last30DaysPlatform = (typeof LAST30DAYS_PLATFORMS)[number];

export const LAST30DAYS_PLATFORM_LABELS: Record<Last30DaysPlatform, string> = {
  weibo: '微博',
  xiaohongshu: '小红书',
  bilibili: 'B站',
  zhihu: '知乎',
  douyin: '抖音',
  wechat: '微信公众号',
  baidu: '百度',
  toutiao: '今日头条',
};

export const last30DaysPlatformSchema = z.enum(LAST30DAYS_PLATFORMS);
export const last30DaysDepthSchema = z.enum(['quick', 'standard', 'deep']);
export type Last30DaysDepth = z.infer<typeof last30DaysDepthSchema>;

export const last30DaysItemSchema = z.strictObject({
  id: z.string().min(1).max(200),
  platform: last30DaysPlatformSchema,
  platformLabel: z.string().min(1).max(40),
  title: z.string().min(1).max(400),
  snippet: z.string().max(800),
  url: z.string().max(2000),
  author: z.string().max(120),
  date: z.string().max(40).nullable(),
  score: z.number().int().min(0).max(1000),
  engagementText: z.string().max(160),
  whyRelevant: z.string().max(300),
});
export type Last30DaysItem = z.infer<typeof last30DaysItemSchema>;

export const last30DaysClusterSchema = z.strictObject({
  title: z.string().min(1).max(300),
  platforms: z.array(last30DaysPlatformSchema).max(8),
  count: z.number().int().nonnegative(),
  summary: z.string().max(600),
  sampleUrls: z.array(z.string().max(2000)).max(5),
});
export type Last30DaysCluster = z.infer<typeof last30DaysClusterSchema>;

export const last30DaysPlatformStatusSchema = z.strictObject({
  platform: last30DaysPlatformSchema,
  label: z.string().min(1).max(40),
  itemCount: z.number().int().nonnegative(),
  error: z.string().max(300).nullable(),
});
export type Last30DaysPlatformStatus = z.infer<typeof last30DaysPlatformStatusSchema>;

export const last30DaysRunSchema = z.strictObject({
  runId: z.string().min(1).max(80),
  account_id: AccountId,
  topic: z.string().trim().min(1).max(200),
  depth: last30DaysDepthSchema,
  selectedPlatforms: z.array(last30DaysPlatformSchema).max(8),
  rangeFrom: z.string().max(40),
  rangeTo: z.string().max(40),
  generatedAt: z.string().max(60),
  fromCache: z.boolean(),
  elapsedMs: z.number().int().nonnegative(),
  clusters: z.array(last30DaysClusterSchema).max(12),
  items: z.array(last30DaysItemSchema).max(160),
  platformStatuses: z.array(last30DaysPlatformStatusSchema).max(8),
});
export type Last30DaysRun = z.infer<typeof last30DaysRunSchema>;

export const last30DaysDiagnoseSourceSchema = z.strictObject({
  source: z.string().min(1).max(40),
  label: z.string().min(1).max(40),
  status: z.enum(['ok', 'warn', 'error']),
  available: z.boolean(),
  reason: z.string().max(400),
  fix: z.string().max(400),
});
export type Last30DaysDiagnoseSource = z.infer<typeof last30DaysDiagnoseSourceSchema>;

export const last30DaysDiagnoseSchema = z.strictObject({
  installed: z.boolean(),
  scriptPath: z.string().max(600).nullable(),
  summary: z.strictObject({
    ok: z.number().int().nonnegative(),
    warn: z.number().int().nonnegative(),
    error: z.number().int().nonnegative(),
  }),
  sources: z.array(last30DaysDiagnoseSourceSchema).max(12),
  notes: z.array(z.string().max(400)).max(8),
  checkedAt: z.iso.datetime(),
  error: z.string().max(500).nullable(),
});
export type Last30DaysDiagnose = z.infer<typeof last30DaysDiagnoseSchema>;

export interface Last30DaysOverview {
  diagnose: Last30DaysDiagnose;
  runs: Last30DaysRun[];
}

export interface Last30DaysSearchResult {
  run: Last30DaysRun;
  runs: Last30DaysRun[];
}

const accountScope = z.strictObject({
  account_id: AccountId,
});

export const last30DaysCommands = {
  'last30days/overview': accountScope,
  'last30days/diagnose': accountScope,
  'last30days/install': accountScope,
  'last30days/search': accountScope.extend({
    topic: z.string().trim().min(1, '请输入要调研的主题或关键词').max(120),
    depth: last30DaysDepthSchema.default('quick'),
    platforms: z.array(last30DaysPlatformSchema).max(8).optional(),
    refresh: z.boolean().default(false),
  }),
  'last30days/deleteRun': accountScope.extend({
    runId: z.string().min(1).max(80),
  }),
} as const;

export type Last30DaysCommand = keyof typeof last30DaysCommands;
