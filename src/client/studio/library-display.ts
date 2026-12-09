import type { LibraryCategory, LibraryItem, LibraryRights } from '@/shared/library';
import type { WewriteRpc } from '../lib/rpc';

export interface LibraryScope {
  rpc: WewriteRpc;
  accountId: string;
}

export const categories: Record<LibraryCategory, string> = {
  own: '自有知识', peer: '同行内容', evidence: '权威证据', original: '原创作品', method: '写作方法',
};
export const categoryIds = Object.keys(categories) as LibraryCategory[];
export const permissionLabels: Record<keyof LibraryRights, string> = {
  local: '本机使用', deepseek: '发送给 DeepSeek', openai: '发送给 OpenAI', youchuang: '发送给优创 AI 生图', quote: '对外引用', visual: '用于视觉生成',
};
export const permissionKeys = Object.keys(permissionLabels) as (keyof LibraryRights)[];
export const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
export const dateText = (date: string) => new Date(date).toLocaleString('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
export const categoryOptions = ['all', ...categoryIds] as const;

export function formatOf(item: LibraryItem, path?: string) {
  if (item.kind === 'feishu') return item.latestVersion ? '飞书正文' : '飞书链接';
  const file = path ?? item.sources.find(s => s.version === item.latestVersion)?.path ?? item.sources[0]?.path;
  const extension = file?.split('.').at(-1)?.toLowerCase() ?? '';
  const names: Record<string,string> = { md:'Markdown', markdown:'Markdown', txt:'TXT', pdf:'PDF', docx:'DOCX · Word', xlsx:'XLSX · Excel', html:'HTML', htm:'HTML' };
  const label = names[extension] || (['png','jpg','jpeg','gif','webp','avif','bmp'].includes(extension) ? extension.toUpperCase() + ' 图片' : '本地资料');
  return file?.toLowerCase().includes('.zip!/') ? 'ZIP · ' + label : label;
}
