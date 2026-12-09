import { z } from 'zod';
import { AccountId } from './accounts';
import type { ImageAspect } from './image-aspect';
import { sunburstFormat } from './sunburst-format';
import { STUDIO_IMAGE_PROVIDERS, type ImageProviderId } from './image-provider-ids';

export const artScenes = {
  journal: '纸面手记与铅笔，俯拍静物，柔和自然光',
  research: '整洁的研究室工作台，玻璃器皿与自然光，写实静物',
  walking: '林荫步道和远处的长椅，清晨柔和光线，纪实摄影',
} as const;
export const visualArtRequest = z.strictObject({
  account_id: AccountId,
  articleId: z.string().min(1),
  sourceVersion: z.string().regex(/^[a-f0-9]{64}$/),
  provider: z.enum(STUDIO_IMAGE_PROVIDERS),
  scene: z.enum(['journal', 'research', 'walking']),
  placement: z.enum(['illustration', 'full']),
  description: z.string().trim().max(800).optional(),
  excerpt: z.string().trim().max(400).optional(),
  expectedModel: z.string().trim().min(1).max(200).optional(),
  confirmed: z.literal(true),
});
export type VisualArtRequest = z.infer<typeof visualArtRequest>;
export type ArtCreative = Pick<VisualArtRequest,'scene'|'placement'|'description'|'excerpt'>;
export function visualArtPrompt(input: ArtCreative, provider?: ImageProviderId, aspect?: ImageAspect) {
  return [
    input.description?.trim() || artScenes[input.scene],
    input.excerpt?.trim() ? '取意于已审母稿原句：“' + input.excerpt.trim() + '”。' : '',
    (provider === 'youchuang' || aspect) ? `画幅 ${sunburstFormat(input.description ?? '', aspect).aspect_ratio}，预留排版空间。` : input.placement === 'full' ? '竖构图，适合作为整张背景，上下预留文字安全区。' : '横向构图，主体完整，适合作为专题插图。',
    '避免文字、数字、标志、水印、人物和身份信息。',
  ].filter(Boolean).join('\n');
}
export type VisualArtResult = { base64: string; mime: string; provider: string; model: string };
