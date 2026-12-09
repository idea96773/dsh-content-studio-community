import { z } from 'zod';
import { AccountId } from './accounts';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const link = z.union([id, z.literal('')]);
const revision = z.number().int().nonnegative();
export const calendarFields = z.strictObject({
  title: z.string().trim().min(1, '请填写排期标题').max(3000),
  axisId: link,
  columnId: link,
  date: z.iso.date(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  notes: z.string().max(3000),
  status: z.enum(['planning', 'writing', 'drafted', 'cancelled', 'archived']),
  delayed: z.boolean(),
  order: z.number().int().min(1).max(999999),
});
export type CalendarFields = z.infer<typeof calendarFields>;
export const calendarItem = calendarFields.extend({
  id,
  account_id: AccountId,
  source: z.strictObject({ planId: id, planRevision: revision.positive(), articleId: id }).nullable(),
  articleId: id.nullable(),
  taskId: id.nullable(),
  detached: z.boolean(),
  overrides: z.array(calendarFields.keyof()),
  baseline: calendarFields.nullable(),
});
export type CalendarItem = z.infer<typeof calendarItem>;
export const calendarBook = z.strictObject({ account_id: AccountId, revision, items: z.array(calendarItem) });
export type CalendarBook = z.infer<typeof calendarBook>;
const scope = z.strictObject({ account_id: AccountId });
const mutation = scope.extend({ revision });
const importRequest = mutation.extend({ planId: id, planRevision: revision.positive() });
export const calendarCommands = {
  'calendar/read': scope,
  'calendar/save': mutation.extend({ id: id.optional(), fields: calendarFields }),
  'calendar/preview': importRequest,
  'calendar/import': importRequest,
};
export const calendarPreview = z.strictObject({
  planId: id,
  planRevision: revision.positive(),
  revision,
  versionOnly: revision,
  changes: z.array(
    z.strictObject({
      kind: z.enum(['add', 'update', 'removed']),
      articleId: id,
      title: z.string(),
      before: calendarFields.nullable(),
      after: calendarFields,
      suggested: calendarFields,
      preserved: z.array(calendarFields.keyof()),
    }),
  ),
});
export type CalendarPreview = z.infer<typeof calendarPreview>;
