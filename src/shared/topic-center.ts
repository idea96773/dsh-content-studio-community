import { z } from 'zod';
import { AccountId } from './accounts';
import type { LibraryCategory } from './library';

const scope = z.strictObject({ account_id: AccountId });
const item = scope.extend({ id: z.uuid() });
const edit = item.extend({ revision: z.number().int().nonnegative() });
const positive = z.number().int().positive();
const text = z.string().trim().max(4000);
export const topicFields = z.strictObject({
  title: text.min(1, '请填写选题名称'),
  origin: z.enum(['reader', 'editor', 'peer', 'library']),
  readers: text, angle: text, columnId: z.string().max(80), format: text, medical: z.boolean(),
});
export type TopicFields = z.infer<typeof topicFields>;
export type TopicOrigin = TopicFields['origin'];
export const topicRef = z.strictObject({
  id: z.uuid(), version: positive, libraryRevision: positive,
  peerRevision: positive.nullable(), paragraph: positive.nullable(),
});
export type TopicRef = z.infer<typeof topicRef>;

export function sameTopicRef(a: TopicRef, b: TopicRef) {
  return a.id === b.id && a.version === b.version && a.libraryRevision === b.libraryRevision
    && a.peerRevision === b.peerRevision && a.paragraph === b.paragraph;
}

export const topicCommands = {
  'topic/count': scope,
  'topic/list': scope,
  'topic/read': item,
  'topic/sources': scope,
  'topic/save': edit.extend({
    fields: topicFields, refs: z.array(topicRef).max(100), titleSourceId: z.uuid().nullable().optional(),
  }),
  'topic/enqueue': edit.extend({
    evidence: text.min(1, '请填写写作依据及适用范围'), difference: text.min(1, '请说明与相关选题的区别'),
    checked: z.literal(true), medicalReview: z.boolean(),
  }),
  'topic/withdraw': edit,
};

export interface TopicSourceOption {
  ref: TopicRef;
  title: string;
  category: LibraryCategory;
  question: string;
}
export interface TopicSources {
  items: TopicSourceOption[];
  columns: { id: string; name: string }[];
  unavailable?: { id: string; status: 'stale' | 'restricted' }[];
}
export interface TopicSourceView extends TopicSourceOption {
  status: 'current' | 'stale' | 'restricted';
  excerpt: string;
  sourceName: string;
  relativePath: string;
}
export interface TopicReview {
  evidence: string;
  difference: string;
  medicalReview: boolean;
  confirmedAt: string;
}
export interface TopicCard {
  id: string;
  account_id: string;
  revision: number;
  fields: TopicFields;
  titleSourceId: string | null;
  stage: 'pool' | 'queue';
  refs: TopicSourceView[];
  review: TopicReview | null;
  problems: string[];
  related: { id: string; title: string; angle: string; sameName: boolean }[];
  usable: boolean;
  updatedAt: string;
}
export interface TopicList { items: TopicCard[] }
