import type { HostContext } from './platform';
import type { WeWriteService } from './service';

interface SystemPromptServiceLike {
  section?(section: {
    readonly name: string;
    readonly order: number;
    readonly text: string | ((context: unknown) => string);
  }): (() => void) | undefined;
}

const STRATEGY_PROMPT_TEXT = [
  '## Content Studio 账号策划协同规范',
  '当用户用自然语言讨论公众号的账号定位、内容主轴比例、栏目设置、起号计划或建议排期时：',
  '1. 先调用 studio_strategy_read 读取当前绑定账号的最新档案、已保存策略、起号计划、排期及待确认草案（含 proposalId 与 contentRevision），无需向用户索要任何工具名、会话 ID 或草案 ID。',
  '2. 首次生成完整策略或起号计划时，调用 studio_strategy_draft（启用主轴比例合计必须为 100%；如重构已有正式策略，历史主轴与栏目只可停用不可删除，弃用项请保留原 id 并置 active:false）或 studio_launch_plan_draft；需要查看建议日期时调用 studio_schedule_preview。',
  '3. 当用户仅要求局部调整（如调整某条主轴比例、修改某个栏目名称或方向、修改起号计划中某篇指定文章、或调整起始排期日期）时，优先调用 studio_strategy_patch 或 studio_launch_plan_patch，仅传入需修改项以保护其他未修改字段不被误伤；若同一会话已有待修订草案，传入读取到的 proposalId 与 contentRevision 在同一草案上递增版本。',
  '4. 所有写工具仅生成待人工确认的草案，绝不直接写入正式数据、绝不声称已正式生效。生成或更新草案后，请用简明业务语言说明改了什么、为什么改，并提醒用户在右侧「AI 策划协同」栏或 Content Studio「账号策划」页面核对差异后确认应用。',
].join('\n');

/**
 * 可选注册到 Harness 0.2.2+ systemPrompt 服务（动态 ctx.get 探测，缺失时静默降级）。
 * 使普通运营人员无需在输入框输入工具名或草案 ID 即可自然协同。
 */
export function registerStrategySystemPrompt(ctx: HostContext, service: WeWriteService): () => void {
  let stopSection: (() => void) | undefined;
  const sync = (enabled: boolean) => {
    if (!enabled) {
      try { stopSection?.(); } catch { /* ignore */ }
      stopSection = undefined;
      return;
    }
    if (stopSection) return;
    try {
      const sp = ctx.get?.('systemPrompt') as SystemPromptServiceLike | undefined;
      if (typeof sp?.section !== 'function') return;
      stopSection = sp.section({
        name: 'dsh-wewrite:strategy-planning',
        order: 650,
        text: STRATEGY_PROMPT_TEXT,
      });
    } catch {
      stopSection = undefined;
    }
  };

  sync(service.agentToolsEnabled());
  let stopGate: (() => void) | undefined;
  try {
    const gateFace = service as { onAgentToolsChanged?: (listener: (enabled: boolean) => void) => (() => void) | undefined };
    stopGate = gateFace.onAgentToolsChanged?.call(service, sync);
  } catch {
    stopGate = undefined;
  }

  return () => {
    try { stopGate?.(); } catch { /* ignore */ }
    try { stopSection?.(); } catch { /* ignore */ }
    stopSection = undefined;
  };
}
