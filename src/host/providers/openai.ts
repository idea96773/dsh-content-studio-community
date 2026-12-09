import { DEFAULT_PROVIDER_MODELS } from '../../shared/image-provider-ids';
import { aspectSize, isStudioImageModel, legacyAspect } from '../../shared/image-aspect';
import { sunburstFormat } from '../../shared/sunburst-format';
import { declareProvider } from './transport';

export const OPENAI_DEFAULT_MODEL = DEFAULT_PROVIDER_MODELS.openai;

export function createOpenAiProvider(fetchImpl?: typeof fetch) {
  return declareProvider({
    id: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: OPENAI_DEFAULT_MODEL,
    endpoint: () => ({ path: '/images/generations' }),
    headers: (cfg) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    }),
    body: (req, model) => {
      const body = { model, prompt: req.prompt, size: req.size, n: req.n };
      if (!isStudioImageModel('openai', model)) return body;
      const size = req.sizingPrompt || req.aspect
        ? aspectSize[sunburstFormat(req.sizingPrompt ?? '', req.aspect ?? legacyAspect[req.size]).aspect_ratio]
        : req.size;
      return { ...body, size, quality: 'high' };
    },
  }, fetchImpl);
}
