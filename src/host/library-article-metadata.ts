import type { ArticleMetadata } from '../shared/library';

// Accept explicit exporter fields. Preserve the publisher's precision and timezone.
function dateField(raw: string | undefined) {
  if (!raw || raw.length > 64) return;
  const value = raw.trim();
  const match = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?)?$/u.exec(value);
  if (!match) return;
  const date = new Date(value.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value.slice(0, 10)) return value;
}

export function articleFields(text: string, attributes: Record<string, string> = {}) {
  const fields = new Map(Object.entries(attributes));
  const header = text.slice(0, 8192).replace(/^\uFEFF/u, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(header);
  for (const line of (match?.[1] ?? header.split(/\r?\n/u).slice(0, 12).join('\n')).split(/\r?\n/u)) {
    const pair = /^(?:>\s*)?(?:\*\*)?([\w\u4e00-\u9fff-]+)(?:\*\*)?\s*[:：]\s*(.+?)\s*$/u.exec(line);
    if (pair && !fields.has(pair[1])) fields.set(pair[1], pair[2].replace(/^(["'])(.*)\1$/u, '$2'));
  }
  const field = (...keys: string[]) => keys.map(k => fields.get(k)?.trim()).find(Boolean);
  const metadata: ArticleMetadata = {};
  const publisher = field('公众号名称','公众号','account_name','publisher','nickname','wechat_name','og:article:author');
  if (publisher && publisher.length <= 256) metadata.publisher = publisher;
  const publishedAt = dateField(field('发布时间','原始发布时间','published_at','publishedAt','publish_time','article:published_time'));
  const downloadedAt = dateField(field('下载时间','download_time','downloaded_at','downloadedAt'));
  if (publishedAt) metadata.publishedAt = publishedAt;
  if (downloadedAt) metadata.downloadedAt = downloadedAt;
  const link = field('原文链接','原文地址','original_url','source_url','url','og:url','canonical');
  if (link && link.length <= 2048) {
    try {
      const url = new URL(link.replace(/^\[[^\]]*\]\(([^)]+)\)$/u, '$1'));
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) metadata.originalUrl = url.href;
    } catch { /* Missing or invalid source URL stays unknown. */ }
  }
  return { title: field('文章标题','标题','title','og:title')?.slice(0, 256),
    metadata: Object.keys(metadata).length ? metadata : undefined };
}
