import { marked } from 'marked';
import { sanitizeUrl } from '../render/sanitize';

export function decodeManuscript(bytes: Uint8Array): string {
  const bom = (bytes[0] << 8) | bytes[1];
  const encodings = bom === 0xfffe ? ['utf-16le'] : bom === 0xfeff ? ['utf-16be'] : ['utf-8', 'gb18030'];
  for (const encoding of encodings) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      if (Array.from(text.slice(0, 4096)).some(c => {
        const n = c.charCodeAt(0);
        return n < 32 && ![9, 10, 12, 13].includes(n);
      }) || text.includes('\0')) break;
      return text;
    } catch { /* Try the next supported encoding. */ }
  }
  throw new Error('无法解码正文，请检查文本编码或文件格式');
}

function htmlImages(html: string): string[] {
  const sources: string[] = [];
  const tags = html.matchAll(/<!--[^]*?-->|<(script|style|pre|code)\b[^>]*>[^]*?<\/\1\s*>|<img\b((?:[^<>"']|"[^"]*"|'[^']*')*)>/giu);
  for (const [, , attributes] of tags) {
    if (!attributes) continue;
    const values = new Map<string, string>();
    for (const attr of attributes.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gu)) {
      values.set(attr[1].toLowerCase(), attr[2] ?? attr[3] ?? attr[4]);
    }
    const src = values.get('src') || values.get('data-src');
    if (src) sources.push(src.replace(/&amp;/gu, '&'));
  }
  return sources;
}

export function manuscriptReferences(text: string) {
  let heading = '';
  const references = new Set<string>();
  const add = (value: string) => {
    references.add(value);
    if (references.size > 256) throw new Error('单篇图片引用超过 256 个，请分批整理');
  };
  marked.walkTokens(marked.lexer(text), token => {
    if (token.type === 'heading' && !heading) heading = token.text.trim();
    if (token.type === 'image') add(token.href);
    if (token.type === 'html' && !('pre' in token && token.pre)) htmlImages(token.text).forEach(add);
  });
  return { heading, references };
}

export function externalImage(ref: string) {
  const url = ref.replaceAll('&amp;', '&');
  if (!/^https?:\/\//i.test(url) || !sanitizeUrl(url)) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.hostname && !parsed.username && !parsed.password ? url : undefined;
  } catch { return undefined; }
}

export function directImportIssue(markdown: string) {
  const local = [...manuscriptReferences(markdown).references].filter(ref => !externalImage(ref));
  return local.length
    ? '正文有 ' + local.length + ' 处配图需要本地附件（' + local.slice(0, 3).map(ref => ref.slice(0, 120)).join('、') +
      '）。请在「资料库」导入包含正文和图片的目录，再从资料详情打开。' : '';
}
