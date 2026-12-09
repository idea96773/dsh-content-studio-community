import { z } from 'zod';
import { isAvailableLayoutTheme } from './layout-theme';

export const layoutOptions = z.strictObject({
  theme: z.string().min(1).max(100),
  fontSize: z.number().int().min(14).max(20),
  lineHeight: z.number().min(1.6).max(2.2),
});
export const appliedLayout = layoutOptions.extend({
  revision: z.number().int().nonnegative(), updatedAt: z.string().nullable(),
});
export type AppliedLayout = z.infer<typeof appliedLayout>;
export const writableLayout = layoutOptions.refine(value =>
  isAvailableLayoutTheme(value.theme) || ['professional-clean','tech-dark','minimal-gray'].includes(value.theme),
  '请选择当前支持的排版主题');
export function articleLayout(article: {theme: string; layout?: AppliedLayout}): AppliedLayout {
  return article.layout ?? {theme:article.theme,fontSize:16,lineHeight:1.85,revision:0,updatedAt:null};
}
export function matchingLayout(a: z.infer<typeof layoutOptions>, b: z.infer<typeof layoutOptions>) {
  return a.theme === b.theme && a.fontSize === b.fontSize && a.lineHeight === b.lineHeight;
}

export const platformReceipt = z.strictObject({
  sourceVersion:z.string().regex(/^[a-f0-9]{64}$/),layoutRevision:z.number().int().nonnegative(),
  receivedAt:z.iso.datetime(), mediaId:z.string().min(1),
});
