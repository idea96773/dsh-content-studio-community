/**
 * convertArticle：Markdown → 微信编辑器可粘贴 HTML（预览 = 产物一致性，AC-8）。
 * 纯函数、确定性（同输入字节级同输出）。产物契约：无 style/link 块、无 h1、样式全内联。
 * 自 @cf-studio/shared-ops/md-html 平移（C2 vendored，禁 import workspace 包）。
 */

import { makeVisualArticle, allVisualThemes } from './visual-article';
import { stripInternalMarkers } from './markdown';
import { renderMarkdownBody } from './blocks';
import { resolveTheme, type RenderTheme } from './themes';

/** CJK 与 ASCII 字符之间插入空格（两遍：ASCII 在前 / CJK 在前）。 */
export function cjkSpacing(text: string): string {
  return text
    .replace(/([A-Za-z0-9])([^\x00-\x7f])/g, '$1 $2')
    .replace(/([^\x00-\x7f])([A-Za-z0-9])/g, '$1 $2');
}

export { stripInternalMarkers } from './markdown';

export interface ConvertInput {
  readonly markdown: string;
  readonly title?: string;
  readonly digest?: string;
  readonly brand?: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly sourceImage?: RenderTheme['sourceImage'];
  readonly theme?: string;
}

/** 完整转换：清内部标记 → 渲染（内联样式 + 主题）→ CJK 间距 → 组装根容器。 */
export function convertArticle(input: ConvertInput): string {
  const template = allVisualThemes.find(theme => theme.id === input.theme);
  if (template) return makeVisualArticle(input, template);
  if(input.theme && !['default','professional-clean','tech-dark','minimal-gray'].includes(input.theme))
    throw Error('原排版主题不可用，请回到原版，或选择新主题后重新应用。');
  const theme = {...resolveTheme(input.theme), sourceImage: input.sourceImage};
  if (input.fontSize !== undefined && Number.isFinite(input.fontSize) && input.lineHeight !== undefined && Number.isFinite(input.lineHeight)) {
    const typography = 'font-size:'+Math.max(12,Math.min(32,input.fontSize))+'px;line-height:'+Math.max(1,Math.min(3,input.lineHeight))+';';
    theme.section += typography;
    theme.p += typography;
  }
  const processed = stripInternalMarkers(input.markdown ?? '');
  const bodyHtml = cjkSpacing(renderMarkdownBody(processed, theme).replace(/\n+$/, ''));
  return `<section style="${theme.section}">\n${bodyHtml}\n</section>`;
}
