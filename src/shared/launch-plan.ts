import { z } from 'zod';
import { AccountId } from './accounts';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const selection = z.union([id, z.literal('')]);
const text = z.string().trim().max(3000);
const revision = z.number().int().nonnegative();
const preset = z.enum(['single', 'matrix']);
export const launchOptions = z.strictObject({
  cycleDays: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(90)]),
  startDate: z.iso.date(),
  weeklyFrequency: z.number().int().min(1).max(21),
  articleCount: z.number().int().min(1).max(180),
});
export const launchArticle = z.strictObject({
  id,
  title: text,
  axisId: selection,
  columnId: selection,
  readers: text,
  angle: text,
  objective: text,
  evidence: text,
  format: text,
  stage: text,
  status: z.enum(['planned', 'ready']),
});
export type LaunchArticle = z.infer<typeof launchArticle>;
export const launchPlan = launchOptions
  .extend({
    goal: text,
    stages: z.array(text.min(1)).max(180),
    instructions: text,
    source: z.strictObject({
      template: z.enum(['manual', 'single', 'matrix']),
      version: z.string().trim().min(1).max(100),
      mode: z.enum(['manual', 'template', 'ai']),
    }),
    articles: z.array(launchArticle).max(180),
  })
  .superRefine((plan, ctx) => {
    if (new Set(plan.articles.map((row) => row.id)).size !== plan.articles.length)
      ctx.addIssue({ code: 'custom', message: '文章内部 ID 重复' });
    if (new Set(plan.stages).size !== plan.stages.length)
      ctx.addIssue({ code: 'custom', message: '阶段名称重复' });
    if ((plan.source.template === 'manual') !== (plan.source.mode === 'manual'))
      ctx.addIssue({ code: 'custom', message: '计划来源与创建方式不一致' });
  });
export type LaunchPlan = z.infer<typeof launchPlan>;
export const storedLaunchPlan = z.strictObject({
  id,
  account_id: AccountId,
  revision: revision.positive(),
  strategyRevision: revision.positive(),
  status: z.enum(['draft', 'confirmed', 'archived']),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  plan: launchPlan,
});
export type StoredLaunchPlan = z.infer<typeof storedLaunchPlan>;
export const launchBook = z.strictObject({
  current: storedLaunchPlan.nullable(),
  history: z.array(storedLaunchPlan),
});
export type LaunchBook = z.infer<typeof launchBook>;
const scope = z.strictObject({ account_id: AccountId });
const mutation = scope.extend({ revision });
export const launchCommands = {
  'launch/read': scope,
  'launch/save': mutation.extend({ strategyRevision: revision.positive(), plan: launchPlan }),
  'launch/confirm': mutation,
  'launch/archive': mutation,
  'launch/generate': mutation.extend({
    strategyRevision: revision.positive(),
    template: preset,
    role: z.string().max(100).optional(),
    ...launchOptions.shape,
  }),
};
export type GenerateLaunchInput = z.infer<(typeof launchCommands)['launch/generate']>;
