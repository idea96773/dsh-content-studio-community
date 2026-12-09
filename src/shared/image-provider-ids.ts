/** Historical IDs remain valid for stored settings, article assets and provider receipts. */
export const IMAGE_PROVIDER_IDS = [
  'openai',
  'doubao',
  'dashscope',
  'jimeng',
  'minimax',
  'azure_openai',
  'gemini',
  'openrouter',
  'replicate',
  'youchuang',
] as const;

export type ImageProviderId = (typeof IMAGE_PROVIDER_IDS)[number];

export const STUDIO_IMAGE_PROVIDERS = ['openai', 'youchuang', 'doubao', 'jimeng', 'gemini'] as const;
/** Initial configuration for a new profile only. An explicitly empty chain stays empty. */
export const DEFAULT_IMAGE_PROVIDER_CHAIN: readonly ImageProviderId[] = ['openai'];
export function isStudioImageProvider(id: ImageProviderId): id is typeof STUDIO_IMAGE_PROVIDERS[number] {
  return STUDIO_IMAGE_PROVIDERS.some(provider => provider === id);
}

/** 未显式指定模型时使用的默认值。 */
export const DEFAULT_PROVIDER_MODELS: Readonly<Record<ImageProviderId, string>> = {
  openai: 'gpt-image-2.6-sunburst',
  doubao: 'doubao-seedream-4-0-250828',
  dashscope: 'wanx2.1-t2i-turbo',
  jimeng: 'jimeng-2.1-latest',
  minimax: 'image-01',
  azure_openai: 'gpt-image-2',
  gemini: 'gemini-2.5-flash-image',
  openrouter: 'openai/gpt-image-2',
  replicate: 'black-forest-labs/flux-schnell',
  youchuang: 'gt-image-2.6-sunburst',
};

/** 凭据引用（ctx.credentials 的 POSIX 环境变量名，F19/F20）。 */
export const CREDENTIAL_REFS = {
  wechatSecret: 'WEWRITE_WECHAT_SECRET',
  image: (providerId: ImageProviderId): string => `WEWRITE_IMG_${providerId.toUpperCase()}`,
} as const;

export function isImageProviderId(value: string): value is ImageProviderId {
  return (IMAGE_PROVIDER_IDS as readonly string[]).includes(value);
}
