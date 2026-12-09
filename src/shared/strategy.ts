import { z } from 'zod';
import { AccountId } from './accounts';
const text = z.string().max(3000);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const row = z.strictObject({
  id,
  name: z.string().trim().min(1, '请填写名称').max(100),
  active: z.boolean(),
});
export const axisSchema = row.extend({ percent: z.number().int().min(0).max(100) });
export const columnSchema = row.extend({ direction: text, axisId: id });
export const strategyFields = z.strictObject({
  position: text,
  readers: text,
  persona: text,
  value: text,
  advantage: text,
  tone: text,
  boundaries: text,
  goals: text,
  axes: z.array(axisSchema).max(300),
  columns: z.array(columnSchema).max(600),
  source: z.strictObject({
    template: z.enum(['custom', 'medical', 'matrix']),
    version: z.string().max(80),
    role: z.string().max(100),
  }),
});
export type Strategy = z.infer<typeof strategyFields>;
export type Axis = Strategy['axes'][number];
export type Column = Strategy['columns'][number];
export const validStrategy = strategyFields.superRefine((s, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  for (const [name, value] of [
    ['一句话定位', s.position],
    ['目标读者', s.readers],
    ['账号人设', s.persona],
    ['核心价值', s.value],
  ])
    if (!value.trim()) issue('请填写' + name);
  if (s.axes.filter((a) => a.active).reduce((sum, a) => sum + a.percent, 0) !== 100)
    issue('启用主轴的比例合计须为 100%');
  if (
    new Set(s.axes.map((a) => a.id)).size !== s.axes.length ||
    new Set(s.columns.map((c) => c.id)).size !== s.columns.length
  )
    issue('内部标识重复');
  const axes = new Map(s.axes.map((a) => [a.id, a]));
  for (const c of s.columns) {
    const a = axes.get(c.axisId);
    if (!a || (c.active && !a.active)) issue('请为栏目「' + c.name + '」选择可用主轴');
  }
});
export const storedStrategy = z.strictObject({
  account_id: AccountId,
  revision: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
  strategy: validStrategy,
});
export type StoredStrategy = z.infer<typeof storedStrategy>;
export const strategyRead = z.strictObject({ account_id: AccountId });
export const strategySave = strategyRead.extend({
  revision: z.number().int().nonnegative(),
  strategy: validStrategy,
});
