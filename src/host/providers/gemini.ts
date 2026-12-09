import { legacyAspect } from '../../shared/image-aspect';
import { sunburstFormat } from '../../shared/sunburst-format';
import { declareProvider } from './transport';

export function createGeminiProvider(fetchImpl?: typeof fetch) {
  return declareProvider({
    id: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash-image',
    endpoint: (_, cfg) => ({path:'/v1beta/models/'+encodeURIComponent(cfg.model ?? 'gemini-2.5-flash-image')+':generateContent'}),
    headers: cfg => ({'Content-Type':'application/json','x-goog-api-key':cfg.apiKey}),
    body: req => {
      const ratio = sunburstFormat(req.sizingPrompt ?? '', req.aspect ?? legacyAspect[req.size]).aspect_ratio;
      return {contents:[{parts:[{text:req.prompt}]}], generationConfig:{responseModalities:['TEXT','IMAGE'],
        ...(ratio === 'auto' ? {} : {imageConfig:{aspectRatio:ratio === '9:21' ? '9:16' : ratio}})}};
    },
  }, fetchImpl);
}
