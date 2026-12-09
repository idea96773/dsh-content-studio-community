import { z } from 'zod';
import { AccountId } from './accounts';

export const V3_DIST_PLATFORMS = ['xhs', 'zhihu', 'toutiao'] as const;
export type V3DistPlatform = (typeof V3_DIST_PLATFORMS)[number];

export const V3_DIST_PLATFORM_META: Record<
  V3DistPlatform,
  {
    label: string;
    shortLabel: string;
    audience: string;
    targetChars: string;
    titleLimit: number;
    allowsOriginalLink: boolean;
    toneGuide: string;
  }
> = {
  xhs: {
    label: '小红书图文笔记',
    shortLabel: '小红书',
    audience: '年轻患者、家属与健康关注人群',
    targetChars: '500–850 字',
    titleLimit: 20,
    allowsOriginalLink: false,
    toneGuide: '标题简短直给（≤20 字），短句分段与要点清单结构，口语克制不夸大疗效，附 5–8 个精准话题标签。',
  },
  zhihu: {
    label: '知乎专业回答',
    shortLabel: '知乎',
    audience: '注重逻辑、证据来源与机制拆解的理性读者',
    targetChars: '1,000–1,600 字',
    titleLimit: 60,
    allowsOriginalLink: true,
    toneGuide: '结论前置、逻辑分层清晰，明确数据口径、研究边界与适用范围，附 3–5 个知乎话题标签。',
  },
  toutiao: {
    label: '今日头条资讯',
    shortLabel: '今日头条',
    audience: '大众资讯读者与中老年健康关注人群',
    targetChars: '800–1,300 字',
    titleLimit: 36,
    allowsOriginalLink: true,
    toneGuide: '核心信息前置、语言平实通俗、小标题清楚易扫读，强化防坑与实用提醒，附 3–5 个资讯标签。',
  },
};

export const v3DistPlatformSchema = z.enum(V3_DIST_PLATFORMS);
const idStr = z.string().trim().min(1).max(160);
const revision = z.number().int().nonnegative();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

function validWechatOriginalLink(value: string): boolean {
  if (!value) return true;
  try {
    const u = new URL(value);
    return (
      u.origin === 'https://mp.weixin.qq.com' &&
      !u.username &&
      !u.password &&
      !/[\s<>]/.test(value) &&
      (/^\/s\/[\w-]+\/?$/.test(u.pathname) ||
        (u.pathname === '/s' && Boolean(u.searchParams.get('__biz')) && Boolean(u.searchParams.get('mid'))))
    );
  } catch {
    return false;
  }
}

export const v3ChannelDraftSchema = z.strictObject({
  platform: v3DistPlatformSchema,
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(100_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  coverHook: z.string().trim().max(120).default(''),
  originalLink: z
    .string()
    .trim()
    .max(2048)
    .refine(validWechatOriginalLink, '请填写有效的微信公众号文章 HTTPS 链接（https://mp.weixin.qq.com/s/...）')
    .default(''),
  sourceVersion: sha256,
  updatedAt: z.iso.datetime(),
  exportedAt: z.iso.datetime().optional(),
  provider: z.string().trim().max(80).optional(),
  model: z.string().trim().max(120).optional(),
});
export type V3ChannelDraft = z.infer<typeof v3ChannelDraftSchema>;

export const v3DistributionRecordSchema = z.strictObject({
  account_id: AccountId,
  articleId: idStr,
  revision,
  drafts: z.strictObject({
    xhs: v3ChannelDraftSchema.optional(),
    zhihu: v3ChannelDraftSchema.optional(),
    toutiao: v3ChannelDraftSchema.optional(),
  }),
  updatedAt: z.iso.datetime(),
});
export type V3DistributionRecord = z.infer<typeof v3DistributionRecordSchema>;

export const v3AdaptLlmOutputSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(100_000),
  tags: z.array(z.string().trim().min(1).max(40)).min(1).max(12),
  coverHook: z.string().trim().max(120),
});
export type V3AdaptLlmOutput = z.infer<typeof v3AdaptLlmOutputSchema>;

const scopeArticle = z.strictObject({
  account_id: AccountId,
  articleId: idStr,
});

const scopedRevision = scopeArticle.extend({ revision });

export const v3DistributionCommands = {
  'v3/distribution/read': scopeArticle,
  'v3/distribution/adapt': scopedRevision.extend({
    platform: v3DistPlatformSchema,
    extraInstruction: z.string().trim().max(400).optional(),
  }),
  'v3/distribution/save': scopedRevision.extend({
    platform: v3DistPlatformSchema,
    title: z.string().trim().min(1, '请填写平台标题').max(200),
    body: z.string().trim().min(1, '请填写平台正文').max(100_000),
    tags: z.array(z.string().trim().min(1).max(40)).max(12),
    coverHook: z.string().trim().max(120).default(''),
    originalLink: z
      .string()
      .trim()
      .max(2048)
      .refine(validWechatOriginalLink, '请填写有效的微信公众号文章 HTTPS 链接（https://mp.weixin.qq.com/s/...）')
      .default(''),
  }),
  'v3/distribution/markExported': scopedRevision.extend({
    platform: v3DistPlatformSchema,
  }),
  'v3/distribution/clear': scopedRevision.extend({
    platform: v3DistPlatformSchema,
  }),
} as const;

export type V3DistributionCommand = keyof typeof v3DistributionCommands;

export type V3ChannelStatus = 'empty' | 'ready' | 'stale';

export interface V3DistributionView {
  record: V3DistributionRecord;
  sourceVersion: string;
  statuses: Record<V3DistPlatform, V3ChannelStatus>;
  article: {
    id: string;
    title: string;
    digest: string;
    theme: string;
    updatedAt: string;
    charCount: number;
    hasCover: boolean;
    layoutRevision: number;
  };
  textModelReady: boolean;
  activeTextModel: string | null;
}
