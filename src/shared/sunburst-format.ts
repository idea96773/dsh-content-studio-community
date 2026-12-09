import { IMAGE_ASPECTS, type ImageAspect } from './image-aspect';

const supportedRatios = IMAGE_ASPECTS.filter(ratio => ratio !== 'auto');

/** The supplier accepts resolution tiers and aspect ratios rather than arbitrary pixel grids. */
export function sunburstFormat(prompt: string, fallback: ImageAspect = '4:3') {
  const text = prompt.normalize('NFKC').replace(
    /(?:不要|不用|不需要|避免)(?:使用|输出|生成|用)?\s*(?:\d{3,5}\s*[x×*]\s*\d{3,5}|\d{1,2}\s*:\s*\d{1,2}|[124]\s*k|正方形|方图|竖图|竖版|竖幅|竖屏)/giu, ' ',
  );
  let aspect_ratio: ImageAspect = /方图|正方形(?:图|画幅|构图|封面|[，。,\s]|$)/u.test(text) ? '1:1' : /竖图|竖版|竖幅|竖屏|纵向(?:构图|画幅)/u.test(text) ? '3:4' : fallback;
  let resolution = '1K';
  const pixels = Array.from(text.matchAll(/(?<![\d.])([1-9]\d{2,4})\s*[x×*]\s*([1-9]\d{2,4})(?![\d.])/giu)).at(-1);
  if (pixels) {
    const width = Number(pixels[1]);
    const height = Number(pixels[2]);
    const longSide = Math.max(width, height);
    resolution = longSide <= 1536 ? '1K' : longSide <= 3072 ? '2K' : '4K';
    let closest = Infinity;
    for (const ratio of supportedRatios) {
      const [w, h] = ratio.split(':').map(Number);
      const distance = Math.abs(Math.log((width / height) / (w / h)));
      if (distance < closest) { closest = distance; aspect_ratio = ratio; }
    }
  }
  // Explicit supplier parameters take precedence over an approximate pixel grid.
  for (const match of text.matchAll(/(?<![\d:])(\d{1,2})\s*:\s*(\d{1,2})(?![\d:])/gu)) {
    const ratio = match[1] + ':' + match[2];
    const supported = supportedRatios.find(item => item === ratio);
    if (supported) aspect_ratio = supported;
  }
  const tier = Array.from(text.matchAll(/(?<![a-z0-9])([124])\s*k(?![a-z0-9]|\s*(?:显示器|电视|摄像机|相机|屏幕|monitor|camera|display|电视机))/giu)).at(-1);
  return { resolution: tier ? tier[1] + 'K' : resolution, aspect_ratio };
}
