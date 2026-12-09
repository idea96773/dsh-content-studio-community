/**
 * Content Studio 统一模型与设置中心契约（V0.1.1 / V1.1 设置中心优化）。
 * 严格隔离共享配置（文本模型、图像供应商、Agent 工具、热点聚合源）与账号级公众号发布授权。
 */

import { z } from 'zod';
import { STUDIO_IMAGE_PROVIDERS, type ImageProviderId } from './image-provider-ids';
import { IMAGE_SIZES, ImageProviderConfigSchema, LlmOverrideSchema } from './schema-base';

import { IMAGE_ASPECTS, OPENAI_IMAGE_MODEL_PRESETS, type ImageAspect } from './image-aspect';
export { OPENAI_IMAGE_MODEL_PRESETS };

export const IMAGE_PROVIDER_META: Readonly<
  Record<
    ImageProviderId,
    {
      readonly label: string;
      readonly defaultBaseUrl: string;
      readonly supportsModelsEndpoint: boolean;
      readonly presets: readonly string[];
    }
  >
> = {
  openai: {
    label: 'OpenAI 图像（GPT Image 2.6）',
    defaultBaseUrl: 'https://api.openai.com/v1',
    supportsModelsEndpoint: true,
    presets: OPENAI_IMAGE_MODEL_PRESETS,
  },
  youchuang: {
    label: '优创 AI · Sunburst',
    defaultBaseUrl: 'https://xp.token6688.com/v1',
    supportsModelsEndpoint: true,
    presets: ['gt-image-2.6-sunburst'],
  },
  doubao: {
    label: '豆包图像（火山引擎）',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    supportsModelsEndpoint: false,
    presets: ['doubao-seededit-3-0-i2i'],
  },
  dashscope: {
    label: '通义万相（DashScope）',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    supportsModelsEndpoint: false,
    presets: ['wanx2.1-t2i-turbo'],
  },
  jimeng: {
    label: '即梦图像（火山引擎）',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    supportsModelsEndpoint: false,
    presets: ['jimeng-2.1-latest'],
  },
  minimax: {
    label: 'MiniMax 图像',
    defaultBaseUrl: 'https://api.minimax.chat/v1',
    supportsModelsEndpoint: false,
    presets: ['image-01'],
  },
  azure_openai: {
    label: 'Azure OpenAI 图像',
    defaultBaseUrl: 'https://your-resource.openai.azure.com',
    supportsModelsEndpoint: false,
    presets: ['gpt-image-2'],
  },
  gemini: {
    label: 'Google Gemini 图像',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    supportsModelsEndpoint: false,
    presets: ['gemini-2.5-flash-image'],
  },
  openrouter: {
    label: 'OpenRouter 图像',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    supportsModelsEndpoint: true,
    presets: ['openai/gpt-image-2'],
  },
  replicate: {
    label: 'Replicate 图像',
    defaultBaseUrl: 'https://api.replicate.com/v1',
    supportsModelsEndpoint: false,
    presets: ['black-forest-labs/flux-schnell'],
  },
};

export type TextModelErrorCategory =
  | 'not-signed-in'
  | 'no-provider'
  | 'no-model'
  | 'missing-credential'
  | 'model-forbidden'
  | 'quota-exceeded'
  | 'network-error'
  | 'host-error'
  | 'unknown';

export const TEXT_MODEL_ERROR_LABELS: Readonly<Record<TextModelErrorCategory, string>> = {
  'not-signed-in': '未登录 DeepSeek 账号',
  'no-provider': '未配置文本供应商',
  'no-model': '未选择模型 ID',
  'missing-credential': '凭据缺失或未生效',
  'model-forbidden': '模型无访问权限或不存在',
  'quota-exceeded': '账号或 API 额度不足',
  'network-error': '网络连接失败或超时',
  'host-error': '宿主模型接口异常',
  unknown: '模型调用异常',
};

/** 按真实源码调用链核对的文本模型使用范围（绝不虚标未接入模块）。 */
export const TEXT_MODEL_USAGE_MODULES: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly mode: 'default-text-model' | 'harness-session' | 'manual-only';
  readonly description: string;
}> = [
  {
    id: 'launch-plan',
    name: '起号计划生成',
    mode: 'default-text-model',
    description: '调用默认文本模型生成账号起号阶段与篇目草案。',
  },
  {
    id: 'title-lab',
    name: '标题实验室',
    mode: 'default-text-model',
    description: '调用默认文本模型执行通用标题与增强 Skill 双模式候选生成。',
  },
  {
    id: 'hotspot-digest',
    name: '热点 AI 速览',
    mode: 'default-text-model',
    description: '调用默认文本模型对单条热点生成中文要点速览。',
  },
  {
    id: 'writing-brief',
    name: '写作任务书成稿',
    mode: 'default-text-model',
    description: '按已核对选题启动受控写作任务，默认沿用本页所选文本模型。',
  },
  {
    id: 'article-pipeline',
    name: '文章生产管线',
    mode: 'default-text-model',
    description: '在文章生产流程中执行大纲与正文生成步骤。',
  },
  {
    id: 'editor-rewrite',
    name: 'AI 局部改写',
    mode: 'default-text-model',
    description: '在文章编辑器中划词局部改写选中段落。',
  },
  {
    id: 'ai-strategy',
    name: 'AI 账号策划',
    mode: 'harness-session',
    description: '由 Harness 左侧原生会话所选模型驱动受控策划工具，不强制依赖本页默认模型。',
  },
  {
    id: 'medical-review',
    name: '文章审核与事实核验',
    mode: 'manual-only',
    description: '当前为人工核验、来源定位与确定性规则门禁，未接入自动 AI 审核调用。',
  },
];

export const sharedSettingsCommands = {
  'settings/shared/read': z.strictObject({
    account_id: z.string().nullable().optional(),
  }),
  'settings/shared/save': z.strictObject({
    account_id: z.string().nullable().optional(),
    llmDefault: LlmOverrideSchema.optional(),
    imageProviders: z.array(ImageProviderConfigSchema).optional(),
    defaultImageSize: IMAGE_SIZES.optional(),
    imageAspect: z.strictObject({ provider: z.enum(['openai', 'youchuang']), ratio: z.enum(IMAGE_ASPECTS) }).optional(),
    agentToolsEnabled: z.boolean().optional(),
    hotspotAggregatorUrl: z.string().max(1000).optional(),
  }),
  'settings/shared/setImageKey': z.strictObject({
    account_id: z.string().nullable().optional(),
    providerId: z.enum(STUDIO_IMAGE_PROVIDERS),
    expectedBase: z.string().max(2048).optional(),
    apiKey: z.string().trim().min(1, 'API Key 不能为空').max(512),
  }),
  'settings/shared/testImage': z.strictObject({
    account_id: z.string().nullable().optional(),
    providerId: z.enum(STUDIO_IMAGE_PROVIDERS),
    mode: z.enum(['local', 'access']),
    baseUrl: z.string().max(1000).optional(),
    model: z.string().max(200).optional(),
  }),
  'settings/shared/testText': z.strictObject({
    account_id: z.string().nullable().optional(),
    mode: z.enum(['local', 'catalog', 'live']),
    provider: z.string().max(120).optional(),
    model: z.string().max(200).optional(),
    confirmLiveCall: z.boolean().optional(),
  }),
} as const;

export type SharedSettingsCommand = keyof typeof sharedSettingsCommands;

export interface ImageProviderTestCheck {
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface TextModelTestResult {
  readonly ok: boolean;
  readonly mode: 'local' | 'catalog' | 'live';
  readonly provider: string;
  readonly model: string;
  readonly testedAt: string;
  readonly latencyMs: number;
  readonly category: TextModelErrorCategory | null;
  readonly summary: string;
  readonly detail: string;
  readonly checks: readonly ImageProviderTestCheck[];
}

export interface ImageProviderTestResult {
  readonly ok: boolean;
  readonly providerId: ImageProviderId;
  readonly mode: 'local' | 'access';
  readonly billingRisk: 'none';
  readonly model: string;
  readonly baseUrl: string;
  readonly testedAt: string;
  readonly latencyMs: number;
  readonly summary: string;
  readonly checks: readonly ImageProviderTestCheck[];
  readonly availableModels?: readonly string[];
}

export interface HarnessAuthStatus {
  readonly status: 'signed-in' | 'signed-out' | 'unknown';
  readonly source: 'deepseek-account' | 'unavailable';
  readonly detail: string;
}

export interface SharedLlmProviderInfo {
  readonly id: string;
  readonly name: string;
  readonly models: readonly string[];
  readonly isAccountProvider: boolean;
}

export interface SharedSettingsView {
  readonly scope: {
    readonly accountId: string | null;
    readonly isWorkspace: boolean;
    readonly sharedAcrossAccounts: true;
  };
  readonly settings: {
    readonly llmDefault: { readonly provider?: string; readonly model?: string };
    readonly imageProviders: readonly z.infer<typeof ImageProviderConfigSchema>[];
    readonly imageAspects?: Partial<Record<'openai' | 'youchuang', ImageAspect>>;
    readonly defaultImageSize: z.infer<typeof IMAGE_SIZES>;
    readonly agentToolsEnabled: boolean;
    readonly hotspotAggregatorUrl: string;
  };
  readonly harnessAuth: HarnessAuthStatus;
  readonly recommendedAccountModel: {
    readonly provider: string;
    readonly providerName: string;
    readonly model: string;
  } | null;
  readonly imageCredentials: Readonly<Record<string, { readonly configured: boolean; readonly writable: boolean }>>;
  readonly llmProviders: readonly SharedLlmProviderInfo[];
  readonly configurableProviders: readonly {
    readonly id: string;
    readonly label: string;
    readonly settingsNs?: string;
    readonly active: boolean;
  }[];
  readonly modelActivity: {
    readonly text?: 'verified' | 'error';
    readonly images: Readonly<Record<string, 'verified' | 'error'>>;
  };
  readonly lastTextTest: TextModelTestResult | null;
  readonly lastImageQueryTests: Readonly<Record<string, ImageProviderTestResult>>;
  readonly wechatStatus: {
    readonly isolatedByAccount: true;
    readonly bound: boolean;
    readonly canManageHere: boolean;
    readonly note: string;
  };
}
