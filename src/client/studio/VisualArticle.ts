import { escapeText } from '@/render/sanitize';
export { articleMarkup, articleParts, defaultLayout, visualThemes, allVisualThemes, type Publication, type LayoutOptions } from '@/render/visual-article';
import type { Publication } from '@/render/visual-article';

export const specimen: Publication = {
  title: '把读书笔记写给明天的自己',
  markdown: '合上书，先留下一句自己的话。\n\n## 先记问题\n\n读完一章，先写下一个还想追问的问题。下一次翻开书，从这句话接着读。\n\n## 给笔记留个入口\n\n在笔记末尾补上页码和日期。一周后再翻回来，看看当时的理解有没有变化。',
};

export function htmlDocument(html: string, title: string, preview = false) {
  const csp = preview ? '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:">' : '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob: https:; base-uri \'none\'; form-action \'none\'">';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    csp + '<title>' + escapeText(title) + '</title></head><body style="margin:0;overflow-wrap:anywhere">' + html + '</body></html>';
}

export function saveFile(contents: Blob, filename: string) {
  const url = URL.createObjectURL(contents), link = document.createElement('a');
  link.href = url;
  link.download = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function copyLayout(html: string) {
  const plain = new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }),
      })]);
      return;
    } catch { /* Embedded clients may only support the trusted copy event. */ }
  }
  let copied = false;
  function handle(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/html', html);
    event.clipboardData.setData('text/plain', plain);
    event.preventDefault();
    copied = true;
  }
  document.addEventListener('copy', handle);
  try { document.execCommand?.('copy'); } finally { document.removeEventListener('copy', handle); }
  if (!copied) throw Error('剪贴板不可用，请使用「导出 HTML」。');
}
