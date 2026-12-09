import { editionCards, editionRules, editionTitle } from './edition';
import { z } from 'zod';
import { AccountId } from './accounts';

export const titleMode = z.enum(['feishu', 'skill']);
export type TitleMode = z.infer<typeof titleMode>;
type Rules = {
  formulaCards?: readonly string[];
  methods: string[];
  dimensions: Record<string, number>;
  roles: string[];
  rewriteGroups: string[];
};
export const TITLE_RULES: Record<TitleMode, Rules> = {
  feishu: editionRules,
  skill: {
    methods: [
      '强时效',
      '实体锚定',
      '数字反差',
      '首次/唯一/极值',
      '阴谋揭秘',
      '冲突对立',
      '反差转折',
      '亲测态度转变',
      '任务结果',
      '生活痛点',
      '身份与场景',
      '收益与损失',
      '对话剧本',
      '问题悬念',
      '隐藏机制与真相',
      '具体场景画面',
    ],
    dimensions: {
      内容兑现度: 25,
      读者相关性: 15,
      具体性: 15,
      好奇缺口: 15,
      收益或后果: 10,
      情绪与冲突: 10,
      清晰与节奏: 5,
      独特性: 5,
    },
    roles: ['综合首选', '稳健版', '传播版', '搜索版', '实验版'],
    rewriteGroups: ['稳健优化', '激进测试'],
  },
};
export const TITLE_FORMULA_CARDS = editionCards;
const id = z.string().regex(/^(?!__proto__$|prototype$|constructor$)[a-zA-Z0-9_-]{1,80}$/);
const note = z.string().trim().max(3000);
const required = note.min(1);
const titleText = z.string().trim().min(1).max(300);
const revision = z.number().int().positive();
export const TITLE_BODY_LIMIT = 100000;
export const titleInput = z
  .strictObject({
    kind: z.enum(['article', 'topic', 'original']),
    text: z.string().max(TITLE_BODY_LIMIT),
    articleId: id.optional(),
    evidence: z.string().trim().max(20000),
    expanded: z.boolean(),
  })
  .refine(
    (v) => (v.articleId ? v.kind === 'article' : !!v.text.trim()),
    '请输入文章、主题或原标题，稿件引用仅适用于文章模式',
  );
export type TitleInput = z.infer<typeof titleInput>;
const score = z.number().int().min(0).max(100);
const candidate = z.strictObject({
  id,
  text: titleText,
  primaryMethod: required,
  secondaryMethod: required.optional(),
  formulaCard: z.string().trim().min(1).max(80).optional(),
  rewriteGroup: required.optional(),
  hook: required,
  scores: z.record(z.string(), score),
  deductions: z.array(z.strictObject({ reason: required, points: score.positive() })).max(20),
  rawScore: score,
  finalScore: score,
  promise: required,
  bodyLocation: note,
  bodyAnswer: note,
  risk: note,
  riskLevel: z.enum(['low', 'medium', 'high']),
  eliminated: z.boolean(),
});
export type TitleCandidate = z.infer<typeof candidate>;
const singleVariable = required
  .max(120)
  .refine((value) => !/[\r\n、；;＋+]/u.test(value), 'A/B 每组仅记录一个变化变量');
const generatedFields = {
  brief: z
    .array(required.refine((line) => !/[\r\n]/.test(line), '每项简报仅限一行'))
    .min(1)
    .max(6),
  candidates: z.array(candidate).min(10).max(18),
  recommendations: z
    .array(
      z.strictObject({
        role: required,
        candidateId: id,
        reason: required,
        strength: required,
        weakness: required,
      }),
    )
    .length(5),
  ab: z
    .array(
      z.strictObject({ a: id, b: id, variable: singleVariable, constants: required, hypothesis: required }),
    )
    .min(2)
    .max(3),
};
export const titleOutput = z.strictObject(generatedFields);
export type TitleOutput = z.infer<typeof titleOutput>;

export function parseTitleOutput(mode: TitleMode, input: TitleInput, raw: unknown, rules = TITLE_RULES[mode]): TitleOutput {
  const data = titleOutput.parse(raw);
  const feishu = mode === 'feishu',
    rewrite = input.kind === 'original';
  const minimum = feishu ? 15 : rewrite ? 12 : 10;
  const maximum = feishu ? 15 : input.expanded || rewrite ? 18 : 12;
  if (data.candidates.length < minimum || data.candidates.length > maximum)
    throw Error('候选数量不符合生成模式');
  if ((feishu && data.brief.length > 5) || (!feishu && data.brief.length < 3))
    throw Error('爆点简报行数不符合生成模式');
  const byId = new Map(data.candidates.map((c) => [c.id, c]));
  const titles = new Set(
    data.candidates.map((c) => c.text.normalize('NFKC').replace(/\s/g, '').toLowerCase()),
  );
  if (byId.size !== data.candidates.length || titles.size !== data.candidates.length)
    throw Error('候选 ID 或标题重复');
  const methods = new Set<string>(),
    groups = new Set<string>();
  for (const c of data.candidates) {
    if(c.formulaCard && !(rules.formulaCards ?? TITLE_FORMULA_CARDS as readonly string[]).includes(c.formulaCard))
      throw Error('标题公式卡不属于当前方法');
    if (
      !rules.methods.includes(c.primaryMethod) ||
      (c.secondaryMethod &&
        (!rules.methods.includes(c.secondaryMethod) || c.primaryMethod === c.secondaryMethod))
    )
      throw Error('主辅方法须来自当前模式的方法库');
    methods.add(c.primaryMethod);
    if (rewrite ? !rules.rewriteGroups.includes(c.rewriteGroup ?? '') : c.rewriteGroup !== undefined)
      throw Error('原标题改写分组与输入类型不一致');
    if (c.rewriteGroup) groups.add(c.rewriteGroup);
    if (c.riskLevel !== 'low' && !c.risk) throw Error('中高风险候选须提供核验理由');
    const dimensions = Object.entries(rules.dimensions);
    if (
      Object.keys(c.scores).length !== dimensions.length ||
      dimensions.some(([label, max]) => !Object.hasOwn(c.scores, label) || c.scores[label] > max)
    )
      throw Error('评分维度或分值超出本模式的上限');
    const sum = Object.values(c.scores).reduce((a, b) => a + b, 0);
    const penalties = c.deductions.reduce((value, line) => value + line.points, 0);
    if (sum !== c.rawScore || c.finalScore !== Math.max(0, sum - penalties))
      throw Error('原始分或扣分后的最终分与明细不符');
  }
  if (methods.size < (rewrite && !feishu ? 4 : 6)) throw Error('不同主方法的覆盖数量不足');
  if (rewrite && groups.size !== rules.rewriteGroups.length)
    throw Error('请覆盖当前模式的全部原标题改写分组');
  const picks = data.recommendations;
  if (
    new Set(picks.map((p) => p.role)).size !== 5 ||
    new Set(picks.map((p) => p.candidateId)).size !== 5 ||
    picks.some((p) => !rules.roles.includes(p.role) || !byId.has(p.candidateId))
  )
    throw Error('推荐须覆盖五个角色，分别引用本批次中不同的候选');
  if (
    !feishu &&
    (byId.get(picks.find((p) => p.role === '综合首选')!.candidateId)!.riskLevel === 'high' ||
      new Set(picks.map((p) => byId.get(p.candidateId)!.primaryMethod)).size === 1)
  )
    throw Error('增强模式的综合首选风险过高或推荐方法单一');
  if (feishu && data.ab.length !== 3) throw Error('飞书模式需要三组 A/B');
  const pairs = new Set<string>();
  for (const pair of data.ab) {
    const key = [pair.a, pair.b].sort().join(':');
    if (pair.a === pair.b || !byId.has(pair.a) || !byId.has(pair.b) || pairs.has(key))
      throw Error('A/B 必须引用本批次两个不同候选，且配对不能重复');
    pairs.add(key);
  }
  return data;
}

const state = z.enum(['passed', 'pending', 'blocked']);
export const titleReview = z.strictObject({
  fact: state,
  risk: state,
  fulfillment: state,
  evidence: note,
  bodyLocation: note,
  bodyAnswer: note,
  bodyExcerpt: note.optional(),
  reason: note,
});
export type TitleReview = z.infer<typeof titleReview>;
export const titleBatchMeta = z.strictObject({
  account_id: AccountId,
  mode: titleMode,
  input: titleInput,
  promptVersion: required,
  promptSha256: z.string().regex(/^[a-f0-9]{64}$/),
  strategyRevision: revision.nullable(),
  articleRevision: z.string().trim().min(1).max(256).nullable(),
  planArticleId: id.nullable().optional(),
  scheduleId: id.nullable().optional(),
});
export type TitleBatchMeta = z.infer<typeof titleBatchMeta>;
export const titleBatch = titleBatchMeta.extend({
  ...generatedFields,
  id,
  revision,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  originalTexts: z.record(id, titleText),
  reviews: z.record(id, titleReview.extend({ reviewedAt: z.iso.datetime().optional() })),
  selection: z
    .strictObject({
      candidateId: id,
      batchRevision: revision,
      reviewedAt: z.iso.datetime(),
      reason: required,
    })
    .nullable(),
});
export type TitleBatch = z.infer<typeof titleBatch>;
export type TitleBatchSummary = Pick<TitleBatch, 'id' | 'mode' | 'revision' | 'updatedAt'> & {
  inputLabel: string;
};
export function isTitleEligible(batch: TitleBatch, candidateId: string): boolean {
  const c = batch.candidates.find((row) => row.id === candidateId),
    review = batch.reviews[candidateId];
  return (
    !!c &&
    !c.eliminated &&
    !!review &&
    review.fact === 'passed' &&
    review.risk === 'passed' &&
    review.fulfillment === 'passed' &&
    (!batch.input.articleId || (!!batch.articleRevision && !!batch.input.text.trim()))
  );
}

export const TITLE_MODE_META: Record<
  TitleMode,
  {
    label: string;
    shortName: string;
    sourceLabel: string;
    skillId: string | null;
    envVar: string;
    suitableTrack: string;
    summary: string;
    outputRule: string;
  }
> = {
  feishu: editionTitle,
  skill: {
    label: '增强标题 · Skill',
    shortName: '增强 Skill',
    sourceLabel: '本机 Skill 原件 (baokuan-title-generator)',
    skillId: 'baokuan-title-generator',
    envVar: 'DSH_TITLE_SKILL_PROMPT_PATH',
    suitableTrack: '科技、互联网及泛行业深度内容（用于医疗稿件时仍需逐项人工核验）',
    summary: '遵循 baokuan-title-generator Skill 原件，覆盖 16 类爆款表达方法与 8 维百分制评分，支持扩展至 18 个候选池。',
    outputRule: '10–12 个（可扩展至 18 个）候选标题 · 8 维评分 · Top 5 角色推荐 · 2–3 组单变量 A/B',
  },
};

export const titlePromptConfig = z.strictObject({
  mode: titleMode,
  path: z.string().trim().min(1).max(1000).optional(),
  promptVersion: z.string().trim().min(1).max(120).optional(),
  promptSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  updatedAt: z.iso.datetime(),
});
export type TitlePromptConfig = z.infer<typeof titlePromptConfig>;

export type TitlePromptHealth = 'ready' | 'missing' | 'hash-mismatch' | 'unreadable' | 'invalid-path';

export interface TitlePromptStatus {
  mode: TitleMode;
  status: TitlePromptHealth;
  source: 'env' | 'configured' | 'default' | 'bundled';
  envVar: string;
  envOverrideActive: boolean;
  configuredPath: string | null;
  resolvedPath: string | null;
  expectedVersion: string;
  expectedSha256: string;
  actualSha256: string | null;
  byteLength: number | null;
  customRegistered: boolean;
  message: string;
}

export interface TitlePromptOverview {
  modes: Record<TitleMode, TitlePromptStatus>;
  textModel: {
    configured: boolean;
    provider: string;
    model: string;
  };
}

export interface TitlePromptReadResult {
  mode: TitleMode;
  promptVersion: string;
  promptSha256: string;
  byteLength: number;
  source: 'env' | 'configured' | 'default' | 'bundled';
  text: string;
}

const scope = z.strictObject({ account_id: AccountId });
const read = scope.extend({ batchId: id });
const write = read.extend({ revision, candidateId: id });
export const titleCommands = {
  'titles/list': scope,
  'titles/read': read.extend({ revision: revision.optional() }),
  'titles/generate': scope.extend({ mode: titleMode.default('feishu'), input: titleInput }),
  'titles/review': write
    .extend({ text: titleText.optional(), review: titleReview.optional() })
    .refine((v) => (v.text !== undefined) !== (v.review !== undefined), '分别保存标题修改或人工核验'),
  'titles/select': write.extend({ intent: z.literal('adopt'), reason: required }),
  'titles/prompt/status': scope,
  'titles/prompt/read': scope.extend({ mode: titleMode }),
  'titles/prompt/configure': scope.extend({
    mode: titleMode,
    path: z.string().trim().max(1000).optional(),
    confirmNewVersion: z.boolean().optional(),
    confirmedSha256: z.string().trim().toLowerCase().regex(/^[a-f0-9]{64}$/).optional(),
    versionLabel: z.string().trim().max(120).optional(),
    reset: z.boolean().optional(),
  }),
};
export type TitleReviewInput = z.infer<(typeof titleCommands)['titles/review']>;
export type TitleSelectInput = z.infer<(typeof titleCommands)['titles/select']>;
export type TitlePromptConfigureInput = z.infer<(typeof titleCommands)['titles/prompt/configure']>;
