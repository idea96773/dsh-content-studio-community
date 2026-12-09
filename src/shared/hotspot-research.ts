import { z } from 'zod';
import { AccountId } from './accounts';

export const hotspotSourceKind = z.enum(['hackernews', 'dailyhot', 'rss']);
export type HotspotSourceKind = z.infer<typeof hotspotSourceKind>;

export const hotspotSourceCategory = z.enum(['tech', 'medical', 'industry', 'general']);
export type HotspotSourceCategory = z.infer<typeof hotspotSourceCategory>;

export const hotspotErrorCategory = z.enum([
  'unconfigured',
  'policy-blocked',
  'dns',
  'tls',
  'timeout',
  'network',
  'http-error',
  'parse-error',
  'empty',
]);
export type HotspotErrorCategory = z.infer<typeof hotspotErrorCategory>;

const sourceId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, '数据源标识仅支持字母、数字、下划线与连字符');

export const hotspotSourceConfigSchema = z.strictObject({
  id: sourceId,
  name: z.string().trim().min(1, '请填写数据源名称').max(80),
  kind: hotspotSourceKind,
  url: z.string().trim().max(2000),
  enabled: z.boolean(),
  builtIn: z.boolean().default(false),
  category: hotspotSourceCategory.default('general'),
  description: z.string().trim().max(300).default(''),
});
export type HotspotSourceConfig = z.infer<typeof hotspotSourceConfigSchema>;

export const hotspotSourceStatusSchema = z.strictObject({
  sourceId,
  status: z.enum(['idle', 'ok', 'error', 'empty']),
  lastAttemptAt: z.iso.datetime().nullable(),
  lastSuccessAt: z.iso.datetime().nullable(),
  errorCategory: hotspotErrorCategory.nullable(),
  lastError: z.string().max(500).nullable(),
  itemCount: z.number().int().nonnegative(),
  latencyMs: z.number().int().nonnegative().nullable(),
});
export type HotspotSourceStatus = z.infer<typeof hotspotSourceStatusSchema>;

export const hotspotResearchItemSchema = z.strictObject({
  id: z.string().min(1).max(200),
  sourceId,
  sourceName: z.string().min(1).max(120),
  sourceKind: hotspotSourceKind,
  title: z.string().min(1).max(500),
  url: z.string().max(2000),
  rank: z.number().int().positive(),
  publishedAt: z.string().max(80).nullable(),
  summary: z.string().max(600),
  fetchedAt: z.iso.datetime(),
  stale: z.boolean().default(false),
});
export type HotspotResearchItem = z.infer<typeof hotspotResearchItemSchema>;

export interface HotspotSourceCacheRecord {
  sourceId: string;
  fetchedAt: string;
  items: HotspotResearchItem[];
}

export const hotspotSourceCacheSchema = z.strictObject({
  sourceId,
  fetchedAt: z.iso.datetime(),
  items: z.array(hotspotResearchItemSchema).max(100),
});

export const hotspotKeywordsRecordSchema = z.strictObject({
  scope: z.string().min(1).max(80),
  keywords: z.array(z.string().trim().min(1).max(40)).max(50),
  updatedAt: z.iso.datetime(),
});

export interface PeerResearchHotspotItem {
  id: string;
  title: string;
  publisher: string;
  date: string;
  question: string;
  tags: string[];
  status: 'reviewed' | 'pending' | 'stale';
}

export interface HotspotSourceView extends HotspotSourceConfig {
  runtime: HotspotSourceStatus;
  cachedCount: number;
  cachedAt: string | null;
}

export interface HotspotResearchOverview {
  sources: HotspotSourceView[];
  items: HotspotResearchItem[];
  peerItems: PeerResearchHotspotItem[];
  keywords: string[];
  lastRefreshAt: string | null;
  hasStaleItems: boolean;
  summary: {
    enabledCount: number;
    healthyCount: number;
    failedCount: number;
    liveItemCount: number;
    peerItemCount: number;
  };
}

export interface HotspotSourceTestResult {
  ok: boolean;
  status: 'ok' | 'error' | 'empty';
  category: HotspotErrorCategory | null;
  message: string;
  itemCount: number;
  latencyMs: number;
  sampleTitles: string[];
}

export const HOTSPOT_ERROR_CATEGORY_LABELS: Record<HotspotErrorCategory, string> = {
  unconfigured: '未配置地址',
  'policy-blocked': '出站安全策略拦截',
  dns: '域名解析失败',
  tls: 'TLS 证书校验失败',
  timeout: '连接超时',
  network: '网络连接受阻',
  'http-error': '上游 HTTP 错误',
  'parse-error': '数据格式解析失败',
  empty: '上游返回为空',
};

export const HOTSPOT_SOURCE_KIND_LABELS: Record<HotspotSourceKind, string> = {
  hackernews: 'Hacker News 官方 API',
  dailyhot: 'JSON 订阅源',
  rss: 'RSS / Atom 订阅源',
};

const optionalScope = z.strictObject({
  account_id: AccountId.nullable().optional(),
});

export const hotspotResearchCommands = {
  'hotspot/research/overview': optionalScope,
  'hotspot/research/refresh': optionalScope.extend({
    sourceId: sourceId.optional(),
    limit: z.number().int().min(1).max(120).optional(),
  }),
  'hotspot/research/testSource': optionalScope.extend({
    sourceId: sourceId.optional(),
    draft: z
      .strictObject({
        name: z.string().trim().min(1).max(80),
        kind: hotspotSourceKind,
        url: z.string().trim().max(2000),
      })
      .optional(),
  }),
  'hotspot/research/saveSource': optionalScope.extend({
    source: z.strictObject({
      id: sourceId.optional(),
      name: z.string().trim().min(1, '请填写数据源名称').max(80),
      kind: hotspotSourceKind,
      url: z.string().trim().max(2000),
      enabled: z.boolean(),
      category: hotspotSourceCategory.optional(),
      description: z.string().trim().max(300).optional(),
    }),
  }),
  'hotspot/research/deleteSource': optionalScope.extend({
    sourceId,
  }),
  'hotspot/research/saveKeywords': optionalScope.extend({
    keywords: z.array(z.string().trim().min(1).max(40)).max(50),
  }),
};

export type HotspotResearchCommand = keyof typeof hotspotResearchCommands;
