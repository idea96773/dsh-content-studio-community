import { z } from 'zod';
import { AccountId } from './accounts';
const scope = z.strictObject({ account_id:AccountId });
export const dailySettings = z.strictObject({
  enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '请选择有效的本地时间'),
  limit: z.number().int().min(1).max(30), retryFailures: z.boolean(),
});
export type DailySettings = z.infer<typeof dailySettings>;
const item = z.strictObject({
  id:z.uuid(), revision:z.number().int().positive(), retryRunId:z.string().optional(), runId:z.string().optional(),
  status:z.enum(['reserved','submitted','failed','skipped']), message:z.string().optional(),
});
const batch = z.strictObject({
  scheduledAt:z.iso.datetime(), startedAt:z.iso.datetime(), finishedAt:z.iso.datetime().nullable(),
  late:z.boolean(), items:z.array(item).max(30), message:z.string(),
});
export const dailyRecord = z.strictObject({
  account_id:AccountId, revision:z.number().int().nonnegative(), settings:dailySettings,
  nextAt:z.iso.datetime().nullable(), lastDay:z.string(), history:z.array(batch).max(30),
});
export type DailyRecord = z.infer<typeof dailyRecord>;
export type DailyBatch = z.infer<typeof batch>;
export const dailyCommands = { 'daily/read':scope, 'daily/save':scope.extend({revision:z.number().int().nonnegative(), settings:dailySettings}) };
export type DailyMethod = keyof typeof dailyCommands;
export type DailyView = DailyRecord & { timeZone:string };
