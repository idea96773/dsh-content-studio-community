/**
 * 豆包（火山方舟 Ark 图片生成，OpenAI 兼容网关）。
 * 凭据走 WEWRITE_IMG_DOUBAO（Bearer）；可选 baseUrl 指向 Ark 网关或兼容中转。
 */

import { ImageProviderError } from './types';
import { declareProvider } from './transport';

export function createDoubaoProvider(fetchImpl?: typeof fetch) {
  return declareProvider({
    id: 'doubao',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seedream-4-0-250828',
    endpoint: () => ({ path: '/images/generations' }),
    headers: (cfg) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    }),
    body: (req, model) => {
      const wide = req.sizingPrompt?.startsWith('21:9');
      if (wide && /seededit/i.test(model)) throw new ImageProviderError({providerId:'doubao',code:'PROVIDER',retryable:false,
        message:'SeedEdit 是图像编辑模型，制作宽封面请配置 Seedream 文生图模型'});
      return {
        model,
        prompt: req.prompt,
        size: wide && /seedream-[45]/i.test(model) ? '3136x1344' : req.size,
        response_format: 'b64_json',
        watermark: false,
      };
    },
  }, fetchImpl);
}
