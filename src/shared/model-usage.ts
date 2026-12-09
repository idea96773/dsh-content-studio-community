import { z } from 'zod';
import { AccountId } from './accounts';

export const usageQuery = z.strictObject({
  account_id: AccountId,
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

export const usageRow = z.strictObject({
  kind: z.enum(['text', 'image']),
  provider: z.string(),
  model: z.string(),
  successful: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  elapsedMs: z.number().nonnegative(),
  lastAt: z.iso.datetime(),
});
export type UsageRow = z.infer<typeof usageRow>;
export type ModelObserver = (kind: UsageRow['kind'], provider: string, model: string) => (result: 'verified' | 'error') => void;
export function usageMonth(date: Date) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
}
