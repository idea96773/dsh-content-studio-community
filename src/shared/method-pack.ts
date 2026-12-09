import { z } from 'zod';

const label = z.string().trim().min(1).max(80).refine(value =>
  !['__proto__', 'prototype', 'constructor'].includes(value) && !/[<>\x00-\x1f]/.test(value));
const prompt = z.string().min(1).max(32000).refine(value =>
  !!value.trim() && !/\x00|<\s*script\b|javascript\s*:|^\s*#!/im.test(value));
const cover = prompt.refine(value => value.includes('【cover_headline】'));
const labels = z.array(label).max(30).refine(list => new Set(list).size === list.length);

export const methodPack = z.strictObject({
  format: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  name: label,
  version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/),
  preferences: z.string().max(1200).default(''),
  title: prompt,
  body: prompt,
  images: prompt,
  coverPlannerWide: prompt,
  coverPlannerCompat: prompt,
  coverRenderWide: cover,
  coverRenderCompat: cover,
  voices: z.array(z.strictObject({name: label, text: prompt})).max(2).default([]),
  rules: z.strictObject({
    methods: labels.refine(v => v.length >= 6),
    dimensions: z.record(label, z.int().positive()).refine(v =>
      Object.keys(v).length <= 12 && Object.values(v).reduce((a,b) => a+b,0) === 100),
    roles: labels.refine(v => v.length === 5),
    rewriteGroups: labels,
    formulaCards: labels,
  }),
});
export type MethodPack = z.infer<typeof methodPack>;
export const storedMethods = z.strictObject({
  active: z.string(),
  history: z.array(methodPack).max(12),
});
export type StoredMethods = z.infer<typeof storedMethods>;
export type MethodSummary = {
  active: string;
  choices: {key:string; name:string}[];
  voices: string[];
};
export const packKey = (pack: MethodPack) => pack.id + '@' + pack.version;
export const maxMethodBytes = 192 * 1024;
