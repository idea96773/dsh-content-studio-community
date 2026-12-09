import type { PlanningStage } from '@/shared/strategy-assistant';

export interface PlanningFocusTarget {
  readonly kind: 'axis' | 'column' | 'article' | 'schedule' | 'stage';
  readonly id?: string;
  readonly name: string;
  readonly detail?: string;
  readonly stage: PlanningStage;
  readonly proposalId?: string;
  readonly sessionId?: string;
  readonly nonce: number;
}

/**
 * 面向普通公众号运营人员的纯自然语言意图构造器：
 * 严禁向用户输入框暴露内部工具函数名（studio_strategy_*）或技术 UUID（proposalId / contentRevision）。
 * 模型通过宿主 systemPrompt 与 studio_strategy_read 自动获知工具契约与最新草案版本。
 */
export function buildNaturalStarterPrompt(
  accountName: string,
  track: string,
  hasStrategy: boolean,
  stage: PlanningStage = 'strategy',
): string {
  const trackText = track ? `（赛道：${track}）` : '';
  if (stage === 'launch') {
    return `请基于账号「${accountName}」${trackText}当前已确认的定位与栏目，帮我制定一份可执行的起号计划并生成建议排期预览。`;
  }
  if (stage === 'schedule') {
    return `请帮我查看账号「${accountName}」${trackText}当前的起号计划与排期安排，我想调整发布节奏或起始日期。`;
  }
  if (hasStrategy) {
    return `请帮我复盘账号「${accountName}」${trackText}当前的定位、内容主轴比例和栏目设置，并告诉我有哪些可以优化的地方。`;
  }
  return `我想为公众号「${accountName}」${trackText}制定账号定位与栏目方案。请先了解当前账号状态，再通过提问和我一起明确目标读者、核心价值、内容主轴与行业合规边界。`;
}

export function buildNaturalRevisePrompt(accountName: string, summary: string): string {
  const topic = summary ? `（${summary}）` : '';
  return `我想继续调整「${accountName}」当前的待确认策划草案${topic}，请先核对最新版本，然后按我的意见局部修改：`;
}

export function buildNaturalFocusPrompt(accountName: string, target: PlanningFocusTarget): string {
  switch (target.kind) {
    case 'axis':
      return `我想只调整「${accountName}」内容主轴「${target.name}」${target.detail ? `（当前 ${target.detail}）` : ''}的比例，其余定位和栏目请保持不变。我的调整想法：`;
    case 'column':
      return `我想局部修改「${accountName}」的栏目「${target.name}」${target.detail ? `（当前方向：${target.detail}）` : ''}，其他栏目和定位字段请保持不变。我希望改成：`;
    case 'article':
      return `我想只修改「${accountName}」起号计划中的这篇选题「${target.name}」${target.detail ? `（${target.detail}）` : ''}，其余篇目请保持原样。我希望改成：`;
    case 'schedule':
      return `我想调整「${accountName}」的建议排期安排${target.name ? `（${target.name}）` : ''}，保留现有篇目内容。我的排期调整要求：`;
    case 'stage':
    default:
      return buildNaturalStarterPrompt(accountName, target.detail ?? '', true, target.stage);
  }
}

export function buildRefreshAfterConflictPrompt(accountName: string): string {
  return `账号「${accountName}」的正式策略或起号计划已更新，请读取最新正式版本并重新生成或同步待确认草案。`;
}
