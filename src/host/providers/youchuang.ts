import { DEFAULT_PROVIDER_MODELS } from '../../shared/image-provider-ids';
import { sunburstFormat } from '../../shared/sunburst-format';
import { postJsonImages } from './transport';
import { ImageProviderError, type ImageProvider } from './types';

export function createYouchuangProvider(fetchImpl?: typeof fetch): ImageProvider {
  const providerId = 'youchuang';
  const model = DEFAULT_PROVIDER_MODELS.youchuang;
  const base = 'https://xp.token6688.com/v1';
  return {
    id: providerId,
    async generate(req, cfg) {
      if (!cfg.apiKey || (cfg.model && cfg.model !== model) || (cfg.baseUrl && cfg.baseUrl.replace(/\/+$/, '') !== base)) {
        throw new ImageProviderError({ providerId, code: 'PROVIDER', retryable: false, message: '请核对优创专用密钥、官方地址及 Sunburst 模型。' });
      }
      return postJsonImages({
        providerId, apiKey: cfg.apiKey, url: base + '/images/generations',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
        body: {
          model, prompt: req.prompt, mode: 'text-to-image', count: req.n,
          // The supplier's lane catalog uses this ID even with the newer gt- model alias.
          lane_id: 'gpt-image-2.6-sunburst@ZQPL:paoliang',
          quality: 'high', output_format: 'png', ...sunburstFormat(req.sizingPrompt ?? req.prompt, req.aspect),
        },
        req, resultModel: model, fetchImpl,
      });
    },
  };
}
