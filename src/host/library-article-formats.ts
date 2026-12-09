import path from 'node:path';
import { digest } from './library-import-files';
import { marked } from 'marked';
import { decodeDocument } from './library-decoder';
import type { ScannedFile } from './library-scan';
import type { LibraryFormatPair } from '../shared/library';

function comparableText(text: string) {
  return text.replace(/!\[插图\]\([^()\s]+\)/gu, '').replace(/\[插图(?:：[^\]\n]*)?\]/gu, '')
    .replace(/([\p{Script=Latin}\p{N}])\s+(?=[\p{Script=Latin}\p{N}])/gu, '$1\0')
    .replace(/\s+/gu, '');
}

async function sameArticle(markdown: ScannedFile, html: ScannedFile, signal?: AbortSignal) {
  // Conservatively preserve pairs with different or unreadable illustrations.
  if (markdown.warnings.length || html.warnings.length ||
      markdown.assets.length !== html.assets.length ||
      markdown.assets.some((asset, i) => asset.hash !== html.assets[i].hash)) return false;
  // Compare visible document text using the same offline HTML reader for both formats.
  // Adjacent bold spans from EasyWechatDownload can leave four literal asterisks between words.
  const comparisonMarkdown = markdown.text.replace(/(?<=\p{L})\*{4}(?=\p{L})/gu, '');
  const rendered = Buffer.from(marked.parse(comparisonMarkdown, { async: false }));
  if (rendered.length > 8 * 1024 * 1024) return false;
  try {
    const extracted = await decodeDocument('html', rendered, signal);
    const mdText = comparableText(extracted.text), htmlText = comparableText(html.text);
    if (mdText === htmlText) return true;
    const title = comparableText(markdown.title);
    return title === comparableText(html.title) && (mdText === title + htmlText || htmlText === title + mdText);
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

export async function groupArticleFormats(files: ScannedFile[], keepBoth: boolean, signal?: AbortSignal) {
  const candidates = new Map<string, { markdown: ScannedFile[]; html: ScannedFile[] }>();
  for (const file of files) {
    const { dir, name, ext } = path.posix.parse(file.relativePath);
    const format = ext.toLowerCase();
    if (!['.md', '.markdown', '.htm', '.html'].includes(format)) continue;
    const stem = path.posix.join(dir, name);
    const group = candidates.get(stem) ?? { markdown: [], html: [] };
    group[format.startsWith('.h') ? 'html' : 'markdown'].push(file);
    candidates.set(stem, group);
  }
  const omitted = new Set<ScannedFile>();
  const pairs: LibraryFormatPair[] = [];
  for (const group of candidates.values()) {
    signal?.throwIfAborted();
    if (group.markdown.length !== 1 || group.html.length !== 1) continue;
    const [markdown] = group.markdown, [html] = group.html;
    const equivalent = await sameArticle(markdown, html, signal);
    if (equivalent && !keepBoth) {
      const supplement = Object.fromEntries(Object.entries(html.metadata ?? {}).filter(([key]) => !Object.hasOwn(markdown.metadata ?? {}, key)));
      if (Object.keys(supplement).length) {
        markdown.metadata = { ...supplement, ...markdown.metadata };
        // Metadata derived from the paired HTML belongs to this exact source version.
        markdown.hash = digest(JSON.stringify([markdown.hash, markdown.metadata]));
      }
      omitted.add(html);
    }
    pairs.push({ markdown: markdown.relativePath, html: html.relativePath, equivalent });
  }
  return { files: files.filter(file => !omitted.has(file)), pairs };
}
