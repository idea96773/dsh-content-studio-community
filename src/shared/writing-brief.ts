import { z } from 'zod';
import { AccountId } from './accounts';
import type { LibraryRights } from './library';
import type { TopicCard } from './topic-center';

export const writingFields = z.strictObject({
  question: z.string().trim().max(4000),
  boundary: z.string().trim().max(4000),
  outline: z.array(z.string().trim().min(1).max(120)).max(20),
  title: z.string().trim().max(64),
});
export type WritingFields = z.infer<typeof writingFields>;
const scope = z.strictObject({ account_id: AccountId });
const read = scope.extend({ id: z.uuid() });
const version = z.number().int().positive();
const edit = read.extend({ revision: z.number().int().nonnegative(), topicRevision: version });
const startItem = z.strictObject({ id: z.uuid(), revision: version, retryRunId: z.string().min(1).optional() });
export type WritingStartItem = z.infer<typeof startItem>;
export const writingCommands = {
  'brief/list': scope,
  'brief/read': read,
  'brief/adopt': edit,
  'brief/save': edit.extend({ fields: writingFields }),
  'brief/confirm': edit.extend({ fields: writingFields }),
  'brief/start': scope.extend({ items: z.array(startItem).min(1).max(30) }),
};
export type WritingCommand = keyof typeof writingCommands;
export type WritingStatus = 'new' | 'draft' | 'confirmed' | 'stale';
export interface WritingAttempt {
  runId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  articleId?: string;
  message?: string;
}
export interface WritingSummary {
  id: string;
  revision: number;
  topicRevision: number;
  title: string;
  status: WritingStatus;
  usable: boolean;
  attempt?: WritingAttempt;
}
export interface WritingDetail extends WritingSummary {
  fields: WritingFields;
  confirmedAt: string | null;
  card: Pick<TopicCard, 'fields' | 'review' | 'refs'> | null;
  rights: Record<string, LibraryRights>;
}
export interface WritingStartResult { id: string; attempt?: WritingAttempt; error?: string }
