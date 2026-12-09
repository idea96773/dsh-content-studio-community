import { TITLE_RULES, type TitleInput, type TitleMode, type TitleOutput } from '@/shared/title-lab';

export function makeTitleOutput(
  mode: TitleMode = 'feishu',
  kind: TitleInput['kind'] = 'article',
  count = mode === 'feishu' ? 15 : 12,
): TitleOutput {
  const { methods, dimensions, roles, rewriteGroups } = TITLE_RULES[mode];
  const candidates = Array.from({ length: count }, (_, i) => ({
    id: 'c' + (i + 1),
    text: '复诊资料整理示例 ' + (i + 1),
    primaryMethod: methods[i % methods.length],
    ...(kind === 'original' ? { rewriteGroup: rewriteGroups[i % rewriteGroups.length] } : {}),
    hook: '提供整理示例',
    scores: { ...dimensions },
    deductions: [{ reason: '表述较长', points: 1 }],
    rawScore: 100,
    finalScore: 99,
    promise: '提供资料整理步骤',
    bodyLocation: '资料整理',
    bodyAnswer: '按日期整理报告。',
    risk: '核实示例来源',
    riskLevel: 'low' as const,
    eliminated: false,
  }));
  return {
    brief: ['复诊资料整理', '为准备复诊的读者提供一个示例', '仅使用演示资料'],
    candidates,
    recommendations: roles.map((role, i) => ({
      role,
      candidateId: candidates[i].id,
      strength: '信息明确',
      weakness: '表述较长',
      reason: '对应明确的阅读场景',
    })),
    ab: Array.from({ length: mode === 'feishu' ? 3 : 2 }, (_, i) => ({
      a: candidates[2 * i].id,
      b: candidates[2 * i + 1].id,
      variable: '句式',
      constants: '主题、读者和投放时段',
      hypothesis: '疑问句可能吸引准备复诊的读者',
    })),
  };
}
