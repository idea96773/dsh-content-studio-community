import { z } from 'zod';
import { AccountId } from './accounts';

export const peerStatus = z.enum(['pending', 'reviewed', 'stale', 'restricted']);
export type PeerStatus = z.infer<typeof peerStatus>;
const field = z.string().trim().max(4000);
const tag = z.string().trim().min(1).max(100);
export const peerNote = z.strictObject({
  question: field.min(1, '请填写读者想解决的问题'), angle: field, opening: field,
  middle: field, ending: field, visual: field, tags: z.array(tag).max(40), verify: field,
});
export type PeerNote = z.infer<typeof peerNote>;
export const peerSource = z.strictObject({
  publisher: z.string().trim().max(160),
  date: z.union([z.literal(''), z.iso.date()]),
  url: z.string().trim().max(2048).refine(value => {
    if (!value) return true;
    try {
      const u = new URL(value);
      return u.protocol === 'https:' && u.hostname === 'mp.weixin.qq.com' && !u.port && !u.username && !u.password;
    } catch { return false; }
  }, '请填写微信公众号 HTTPS 原文链接，或暂时留空'),
});
export type PeerSource = z.infer<typeof peerSource>;
const scope = z.strictObject({ account_id: AccountId });
const item = scope.extend({ id: z.uuid() });
const positive = z.number().int().positive();
const edit = item.extend({ revision: z.number().int().nonnegative(), libraryRevision: positive, version: positive });
export const peerCommands = {
  'peer/list': scope.extend({
    query: z.string().trim().max(4000).optional(), status: peerStatus.optional(),
    publisher: z.string().trim().max(160).optional(), topic: tag.optional(),
  }),
  'peer/read': item,
  'peer/saveSource': edit.extend({ source: peerSource }),
  'peer/saveNote': edit.extend({ note: peerNote, paragraph: positive }),
};
export type PeerRow = {
  id: string; title: string; status: PeerStatus; version: number;
  publisher: string; date: string; question: string; tags: string[];
};
export interface PeerTopic {
  topic: string; articleCount: number; publisherCount: number;
  articles: { id: string; title: string; publisher: string; question: string }[];
}
export interface PeerList {
  items: PeerRow[]; restrictedIds?: string[]; total: number; reviewed: number; publishers: string[]; topics: PeerTopic[];
}
export interface PeerSnapshot {
  version: number; sourceName: string; relativePath: string; imageCount: number;
  paragraphs: { number: number; text: string }[];
}
export interface PeerDetail extends PeerRow {
  revision: number; libraryRevision: number; source: PeerSource | null;
  sourceChecked?: Pick<PeerSnapshot, 'version' | 'sourceName' | 'relativePath'> | null;
  note: PeerNote | null; updatedAt: string | null; current: PeerSnapshot | null;
  anchor: { version: number; sourceName: string; relativePath: string; paragraph: number; text: string } | null;
}
