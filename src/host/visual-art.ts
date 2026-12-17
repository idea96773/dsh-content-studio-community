import { isStudioImageModel, type ImageAspect } from '../shared/image-aspect';
import { imageTarget } from './credential-registry';
import { visualArtPrompt, type VisualArtRequest, type VisualArtResult } from '../shared/visual-art';
import { CREDENTIAL_REFS, DEFAULT_PROVIDER_MODELS } from '../shared/image-provider-ids';
import type { SettingsRecord } from './domain';
import { PROVIDER_FACTORIES } from './images';
import { checkImageDecoder } from './providers/image-response';
import { unwrapCredential } from './platform';
import type { ServiceDeps } from './service';

/** One explicit request goes to the selected provider using exactly the prompt displayed in the editor. */
export async function generateVisualArt(
  input: VisualArtRequest, settings: Pick<SettingsRecord, 'imageProviders'>,
  deps: Pick<ServiceDeps, 'credentials' | 'fetchImpl'>, signal: AbortSignal, savedAspect?: ImageAspect,
): Promise<VisualArtResult> {
  const config = settings.imageProviders.find(entry => entry.providerId === input.provider);
  if (!config) throw Error('图片供应商配置已变更，请重新选择。');
  const model = config.model || DEFAULT_PROVIDER_MODELS[input.provider];
  if (input.expectedModel && model !== input.expectedModel) throw Error('图片模型配置已变化，请重新打开模型选择面板。');
  const apiKey = unwrapCredential(await deps.credentials.resolve(input.provider === 'youchuang' ? CREDENTIAL_REFS.image(input.provider) : config.credentialRef, imageTarget(input.provider, config.baseUrl)));
  if (!apiKey) throw Error('当前供应商尚未配置图片凭据。');
  signal.throwIfAborted();
  await checkImageDecoder(signal);
  signal.throwIfAborted();
  const provider = PROVIDER_FACTORIES[input.provider](deps.fetchImpl);
  const aspect = isStudioImageModel(input.provider, model) ? savedAspect : undefined;
  const result = await provider.generate({
    prompt: visualArtPrompt(input, input.provider, aspect), aspect, sizingPrompt: input.description ?? '',
    size: input.placement === 'full' ? '1024x1536' : '1536x1024', n: 1, signal,
  }, { apiKey, model, baseUrl: config.baseUrl });
  const img = result.images[0];
  if (!img?.buffer.length || !/^image\/(png|webp|jpe?g)$/.test(img.mime) || img.buffer.length > 8 * 1024 * 1024)
    throw Error('供应商未返回可用的 PNG、JPEG 或 WebP 图片。');
  return { base64: img.buffer.toString('base64'), mime: img.mime, provider: input.provider, model: result.model };
}
