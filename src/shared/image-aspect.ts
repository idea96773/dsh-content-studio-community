export const IMAGE_ASPECTS = ['1:1', 'auto', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '21:9', '9:21'] as const;
export type ImageAspect = typeof IMAGE_ASPECTS[number];
export const aspectLabel: Record<ImageAspect, string> = {
  '1:1': '1:1 正方形', auto: '自适应', '3:2': '3:2 横版', '2:3': '2:3 竖版',
  '4:3': '4:3 横版', '3:4': '3:4 竖版', '5:4': '5:4 横版', '4:5': '4:5 竖版',
  '16:9': '16:9 横屏', '9:16': '9:16 竖屏', '21:9': '21:9 超宽', '9:21': '9:21 超长',
};

// OpenAI-compatible endpoints take a pixel grid. Keep each fixed ratio exact at about one megapixel.
export const aspectSize: Record<ImageAspect, string> = {
  '1:1': '1024x1024', auto: 'auto', '3:2': '1248x832', '2:3': '832x1248',
  '4:3': '1152x864', '3:4': '864x1152', '5:4': '1120x896', '4:5': '896x1120',
  '16:9': '1280x720', '9:16': '720x1280', '21:9': '1568x672', '9:21': '672x1568',
};
export const legacyAspect = {
  '1024x1024': '1:1', '1536x1024': '3:2', '1024x1536': '2:3', '1344x768': '16:9', '768x1344': '9:16',
} as const;

export const OPENAI_IMAGE_MODEL_PRESETS = ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] as const;
export function isStudioImageModel(provider: string, model: string) {
  return provider === 'youchuang' || (provider === 'openai' && OPENAI_IMAGE_MODEL_PRESETS.some(id => id === model));
}
