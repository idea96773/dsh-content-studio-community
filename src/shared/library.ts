import { z } from 'zod';
import { AccountId } from './accounts';

export const libraryCategory = z.enum(['own', 'peer', 'evidence', 'original', 'method']);
export type LibraryCategory = z.infer<typeof libraryCategory>;
export const libraryRights = z.strictObject({
  local: z.boolean(),
  deepseek: z.boolean(),
  openai: z.boolean(),
  youchuang: z.boolean().optional(),
  quote: z.boolean(),
  visual: z.boolean(),
});
export type LibraryRights = z.infer<typeof libraryRights>;

export function allowsImageRecipients(rights: LibraryRights, providers: readonly string[]) {
  // Sunburst is explicit-only: no fallback to or from this metered provider.
  const recipients = providers[0] === 'youchuang' ? ['youchuang'] : providers.filter(p => p !== 'youchuang');
  return recipients.length > 0 && recipients.every(p =>
    p === 'youchuang' ? rights.youchuang === true : p === 'openai' && rights.openai);
}

export interface LibrarySource {
  name: string;
  path: string;
  version: number;
}
export const articleMetadata = z.object({
  originalTitle: z.string().max(256).optional(),
  publisher: z.string().max(256).optional(),
  publishedAt: z.string().max(64).optional(),
  downloadedAt: z.string().max(64).optional(),
  originalUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
});
export type ArticleMetadata = z.infer<typeof articleMetadata>;
export interface LibraryItem {
  metadata?: ArticleMetadata;
  id: string;
  title: string;
  category: LibraryCategory;
  kind: 'local' | 'feishu';
  revision: number;
  latestVersion: number;
  latestImageCount?: number;
  createdAt: string;
  updatedAt: string;
  sources: LibrarySource[];
  rights: LibraryRights;
}
export interface LibraryList {
  watchItemIds?: string[];
  revision: number;
  items: LibraryItem[];
}
export interface LibraryDetail extends LibraryItem {
  version: number;
  text: string;
  assets: { relativePath: string; hash: string; mime: string }[];
  warnings: string[];
  versions: { version: number; createdAt: string; sourceName: string; relativePath: string }[];
  audit: { at: string; version: number; reason: 'manual' | 'version' | 'source'; before: LibraryRights; after: LibraryRights }[];
}
export interface LibraryPreviewRow {
  relativePath: string;
  title: string;
  status: 'new' | 'duplicate' | 'updated' | 'unsupported' | 'unreadable';
  assetCount?: number;
  warnings: string[];
}
export interface LibraryFormatPair {
  markdown: string;
  html: string;
  equivalent: boolean;
}
export interface LibraryPreview {
  canRemember?: boolean;
  token: string;
  sourceName: string;
  rows: LibraryPreviewRow[];
  pairs?: LibraryFormatPair[];
}

/** Keep resource selectors that identify a sheet, table or view, drop sharing trackers. */
export function normalizeFeishuUrl(raw: string): string {
  const message = '请输入飞书或 Lark 的 HTTPS 文档、知识库、表格或文件链接';
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw Error(message);
  }
  if (
    raw.length > 2048 || url.protocol !== 'https:' || url.username || url.password || url.port ||
    !/(^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname) ||
    !/^\/(?:wiki|docx?|docs|sheets|base|bitable|file|mindnotes|slides|drive\/(?:folder|file))\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
  ) throw Error(message);
  const canonical = new URL(url.origin + url.pathname.replace(/\/$/, ''));
  for (const key of ['record', 'sheet', 'table', 'view']) {
    const value = url.searchParams.get(key);
    if (value && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) canonical.searchParams.set(key, value);
  }
  return canonical.href;
}

const scope = z.strictObject({ account_id: AccountId });
const item = scope.extend({ id: z.uuid() });
const previewToken = scope.extend({ token: z.string().min(1).max(128) });
export const libraryCommands = {
  'library/list': scope,
  'library/assetData': item.extend({ version: z.number().int().positive(), hash: z.string().regex(/^[a-f0-9]{64}$/), thumbnail: z.boolean().optional() }),
  'library/watchDir/get': scope,
  'library/watchDir/set': previewToken,
  'library/openArticle': item.extend({ version: z.number().int().positive() }),
  'library/read': item.extend({ version: z.number().int().min(0).optional() }),
  'library/preflight': scope.extend({ directory: z.string().trim().min(1).max(32767), keepBothFormats: z.boolean().optional(), savedDirectory: z.literal(true).optional() }),
  'library/commit': previewToken.extend({ category: libraryCategory }),
  'library/cancel': previewToken,
  'library/rights': item.extend({ revision: z.number().int().positive(), rights: libraryRights }),
  'library/syncFeishu': item.extend({ revision: z.number().int().positive(),
    markdown: z.string().trim().min(1).max(2 * 1024 * 1024).optional() }),
  'library/search': scope.extend({ query: z.string().trim().min(1).max(200) }),
  'library/feishu': scope.extend({
    name: z.string().trim().min(1).max(160),
    url: z.string().trim().min(1).max(2048),
    category: libraryCategory,
  }),
};
