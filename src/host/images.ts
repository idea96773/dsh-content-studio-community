/**
 * 图片步装配（F7 / AC-9）：providers fallback 链 + ImageRecord 产线。
 * 从 service 拆出（单文件 <=300 行纪律）；凭据经注入的 resolver 读取（ADR-006）。
 */

import { legacyAspect, type ImageAspect } from '../shared/image-aspect';
import { checkImageDecoder } from './providers/image-response';
import { imageTarget, type CredentialTarget } from './credential-registry';
import { randomUUID } from 'node:crypto';
import { CREDENTIAL_REFS, isStudioImageProvider, type ImageProviderId } from '../shared/image-provider-ids';
import type { ImageRecord, SettingsRecord } from './domain';
import type { ImagesGenerator } from './pipeline/engine';
import { runImageFallback } from './providers/registry';
import type { ImageGenRequest, ImageProvider, ImageSize, ResolvedProviderConfig } from './providers/types';
import { createAzureOpenAiProvider } from './providers/azure-openai';
import { createDoubaoProvider } from './providers/doubao';
import { createDashscopeProvider } from './providers/dashscope';
import { createGeminiProvider } from './providers/gemini';
import { createJimengProvider } from './providers/jimeng';
import { createMinimaxProvider } from './providers/minimax';
import { createOpenAiProvider } from './providers/openai';
import { createOpenrouterProvider } from './providers/openrouter';
import { createYouchuangProvider } from './providers/youchuang';
import { createReplicateProvider } from './providers/replicate';

export const PROVIDER_FACTORIES: Readonly<Record<ImageProviderId, (fetchImpl?: typeof fetch) => ImageProvider>> = {
  openai: createOpenAiProvider,
  doubao: createDoubaoProvider,
  dashscope: createDashscopeProvider,
  jimeng: createJimengProvider,
  minimax: createMinimaxProvider,
  azure_openai: createAzureOpenAiProvider,
  gemini: createGeminiProvider,
  openrouter: createOpenrouterProvider,
  replicate: createReplicateProvider,
  youchuang: createYouchuangProvider,
};

export interface ImagesGeneratorDeps {
  readonly observeUsage?: import('../shared/model-usage').ModelObserver;
  readonly observe?: (id: ImageProviderId) => (state: 'verified' | 'error') => void;
  readonly getImageAspect?: (provider: ImageProviderId) => ImageAspect | undefined;
  readonly getSettings: () => SettingsRecord;
  readonly resolveCredential: (ref: string, target: CredentialTarget) => Promise<string | undefined>;
  readonly now: () => Date;
  readonly persist: (records: readonly ImageRecord[]) => Promise<void>;
  /** 可信宿主传输注入，仅供受控测试。生产默认使用公网校验和固定连接地址。 */
  readonly fetchImpl?: typeof fetch;
}

export interface SingleImageRequest {
  readonly prompt: string;
  readonly size?: ImageSize;
  readonly articleId: string;
  readonly kind: 'cover' | 'body';
  readonly providerId?: ImageProviderId;
  readonly sizingPrompt?: string;
  readonly signal?: AbortSignal;
}

export interface ExtendedImagesGenerator extends ImagesGenerator {
  generateSingle(input: SingleImageRequest): Promise<ImageRecord>;
}

export function createImagesGenerator(deps: ImagesGeneratorDeps): ExtendedImagesGenerator {
  async function resolveRuntime(only?: ImageProviderId) {
    const settings = deps.getSettings();
    const configured = settings.imageProviders.filter(entry => isStudioImageProvider(entry.providerId));
    const chain = only ? configured.filter(p => p.providerId === only) : configured;
    if (!chain.length) throw Error('尚未启用当前生图所需的供应商，请前往模型与设置添加。');
    const observers = new Map(chain.map(entry => [entry.providerId, deps.observe?.(entry.providerId)]));
    const keys = await Promise.all(
      chain.map(async (entry) => String((await deps.resolveCredential(entry.providerId === 'youchuang' ? CREDENTIAL_REFS.image('youchuang') : entry.credentialRef, imageTarget(entry.providerId, entry.baseUrl))) ?? '')),
    );
    const configs = new Map<ImageProviderId, ResolvedProviderConfig>(
      chain.map((entry, index) => [
        entry.providerId,
        {
          apiKey: keys[index],
          ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
          ...(entry.model ? { model: entry.model } : {}),
        },
      ]),
    );
    const providers = chain
      .map((entry): ImageProvider => {
        const provider = PROVIDER_FACTORIES[entry.providerId](deps.fetchImpl);
        const record = observers.get(entry.providerId);
        return {
          id: provider.id,
          async generate(req, cfg) {
            const usage = deps.observeUsage?.('image', provider.id, cfg.model || '供应商默认');
            try {
              const aspect = req.aspect ?? deps.getImageAspect?.(provider.id) ?? (provider.id === 'openai' ? legacyAspect[req.size] : undefined);
              const result = await provider.generate({ ...req, aspect }, cfg);
              const state = result.images[0]?.buffer.length ? 'verified' : 'error';
              record?.(state); usage?.(state);
              return result;
            } catch (error) {
              if (!req.signal?.aborted) { record?.('error'); usage?.('error'); }
              throw error;
            }
          },
        };
      });
    const resolveConfig = (providerId: ImageProviderId): ResolvedProviderConfig =>
      configs.get(providerId) ?? { apiKey: '' };
    return { settings, providers, resolveConfig };
  }

  async function produceOne(
    prompt: string,
    articleId: string | undefined,
    kind: 'cover' | 'body',
    size?: ImageSize,
    signal?: AbortSignal,
    only?: ImageProviderId,
    sizingPrompt?: string,
  ): Promise<ImageRecord> {
    await checkImageDecoder(signal);
    signal?.throwIfAborted();
    const { settings, providers, resolveConfig } = await resolveRuntime(only);
    const req: ImageGenRequest = {
      prompt,
      size: size ?? settings.defaultImageSize,
      n: 1,
      sizingPrompt,
      aspect: size ? legacyAspect[size] : undefined,
      ...(signal ? { signal } : {}),
    };
    // An explicitly selected metered Sunburst request must not be retried or billed by another vendor.
    const primary = providers[0];
    if (only && (!primary || !resolveConfig(only).apiKey)) throw Error('所选图片供应商尚未配置');
    const outcome = primary && (only || primary.id === 'youchuang')
      ? { providerId: primary.id, result: await primary.generate(req, resolveConfig(primary.id)) }
      : await runImageFallback(providers.filter(p => p.id !== 'youchuang'), resolveConfig, req);
    const image = outcome.result.images[0];
    if (!image?.buffer.length) throw Error('供应商没有返回可用图片');
    // The shared transport has already decoded the exact bytes and checked the HTTP MIME.
    signal?.throwIfAborted();
    return {
      v: 1,
      id: `img_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      articleId: articleId ?? 'pending',
      kind,
      mime: image?.mime ?? 'image/png',
      base64: (image?.buffer ?? Buffer.alloc(0)).toString('base64'),
      provider: outcome.providerId,
      model: outcome.result.model,
      prompt,
      createdAt: deps.now().toISOString(),
    };
  }

  return {
    generateSingle: async ({ prompt, size, articleId, kind, signal, providerId, sizingPrompt }) => {
      const record = await produceOne(prompt, articleId, kind, size, signal, providerId, sizingPrompt);
      await deps.persist([record]);
      return record;
    },
    generate: async ({ count, articleId }) => {
      const cover = await produceOne('为文章生成封面图：风格克制、信息密度高，深色纯色背景，无文字水印', articleId, 'cover');
      const bodies: ImageRecord[] = [];
      for (let index = 0; index < count; index += 1) {
        bodies.push(await produceOne(`正文配图 ${index + 1}：克制的信息图风格，单主题，无文字水印`, articleId, 'body'));
      }
      const stored = [cover, ...bodies];
      await deps.persist(stored);
      return { coverImageId: stored[0].id, bodyImageIds: bodies.map((record) => record.id) };
    },
  };
}
