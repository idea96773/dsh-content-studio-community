import { LAUNCH_TEMPLATES } from '../../shared/launch-templates';
import type { ToolRunContext, WewriteToolDefinition } from '../platform';
import type { LaunchPlanPatchInput, StrategyAssistantService, StrategyPatchInput } from '../strategy-assistant';
import { asArgsRecord, coerceInteger, jsonSchema, textBlocks, toolError } from './output-helpers';

/**
 * Content Studio AI 策划助手工具集（V2 增强）：
 * 全部强绑定宿主当前激活命名账号（忽略模型传入的任何 account_id），
 * 写操作一律只生成/局部更新待人工确认的草案（StrategyProposal），绝不直接覆盖正式策略、起步计划或排期。
 */
export function buildStrategyAgentTools(assistant: StrategyAssistantService, sessionId: (exec: ToolRunContext) => string): WewriteToolDefinition[] {
  const revisionParameters = {
    proposalId: { type: 'string', description: '继续修改同一会话的草案时传入原草案 ID' },
    contentRevision: { type: 'integer', minimum: 1, description: '修改已有草案时须同时传入读取到的最新内容版本' },
  };
  const revision = (record: Record<string, unknown>) => ({
    ...(record.proposalId !== undefined ? { proposalId: String(record.proposalId) } : {}),
    ...(record.contentRevision !== undefined ? { contentRevision: coerceInteger(record.contentRevision) ?? 0 } : {}),
  });
  const draftMeta = (_args: unknown, value: unknown) => {
    const row = asArgsRecord(value);
    return row.ok === true
      ? { ok: true, accountId: row.accountId, proposalId: row.proposalId } : { ok: false };
  };
  const patchMeta = (_args: unknown, value: unknown) => {
    const row = asArgsRecord(value);
    return row.ok === true
      ? {
          ok: true,
          accountId: row.accountId,
          proposalId: row.proposalId,
          contentRevision: row.contentRevision,
          summary: row.summary,
          changedFields: row.changedFields,
        }
      : { ok: false };
  };

  const readTool: WewriteToolDefinition = {
    name: 'studio_strategy_read',
    description:
      '读取用户已在账号策划页面显式绑定到本会话的工作账号，返回档案、现有策略、起步计划与篇目、排期摘要以及待确认草案及其内容版本。',
    timeoutMs: 15000,
    parameters: jsonSchema({}),
    output: {
      schema: jsonSchema({ ok: { type: 'boolean' } }, ['ok']),
      render: (_args, value) => {
        const rec = asArgsRecord(value);
        if (rec.ok !== true) return textBlocks(String(asArgsRecord(rec.error).message ?? '无法读取当前账号策划上下文'));
        return textBlocks(JSON.stringify({
          account: rec.account, strategy: rec.strategy, launchPlan: rec.launchPlan,
          calendar: rec.calendar, pendingProposals: rec.pendingProposals,
        }));
      },
    },
    async execute(_args: unknown, exec: ToolRunContext) {
      try {
        const context = await assistant.readCurrentAccountContext(() => sessionId(exec));
        return { ok: true, ...context };
      } catch (error) {
        return toolError(
          typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'strategy-read-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };

  const draftStrategyTool: WewriteToolDefinition = {
    name: 'studio_strategy_draft',
    description:
      '为 Content Studio 当前选定工作账号生成结构化的「账号定位与栏目策略」待确认草案。不会直接覆盖正式策略，需用户在「账号策划」页面核对差异并确认应用。主轴启用比例合计必须为 100%，所有启用栏目必须引用已启用的主轴 id；已有正式策略的历史主轴与栏目不可物理删除，弃用时请保留原 id 并设为 active:false（若未列出，系统会自动将其保留为停用状态以保护历史关联）。',
    timeoutMs: 15000,
    parameters: jsonSchema(
      {
        ...revisionParameters,
        summary: { type: 'string', description: '本版策划建议的核心说明与变更摘要' },
        reason: { type: 'string', description: '可选：本次制定或修改该草案的原因说明' },
        strategy: {
          type: 'object',
          description:
            '符合 validStrategy 规范的完整策略对象：{ position, readers, persona, value, advantage, tone, boundaries, goals, axes: [{ id, name, active, percent }], columns: [{ id, name, active, direction, axisId }], source: { template: "custom"|"medical"|"matrix", version, role } }',
        },
      },
      ['summary', 'strategy'],
    ),
    output: {
      schema: jsonSchema({
        ok: { type: 'boolean' }, proposalId: { type: 'string' },
        accountName: { type: 'string' }, error: { type: 'object' },
      }, ['ok']),
      presentationMeta: draftMeta,
      render: (_args, value) => {
        const rec = asArgsRecord(value);
        if (rec.ok !== true) return textBlocks(String(asArgsRecord(rec.error).message ?? '策略草案校验失败'));
        return textBlocks(
          `已为账号「${String(rec.accountName ?? '')}」保存待确认策略草案，proposalId=${String(rec.proposalId)}，contentRevision=${String(rec.contentRevision)}。继续修改时使用同一 ID 和当前内容版本。请在 Content Studio「账号策划」核对并确认。`,
        );
      },
    },
    async execute(args: unknown, exec: ToolRunContext) {
      const record = asArgsRecord(args);
      try {
        const proposal = await assistant.draftStrategyProposal(() => sessionId(exec), {
          ...revision(record),
          summary: typeof record.summary === 'string' ? record.summary : '',
          ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
          strategy: record.strategy,
        });
        return {
          ok: true,
          proposalId: proposal.id,
          accountId: proposal.account_id,
          contentRevision: proposal.contentRevision,
          accountName: proposal.accountName,
          status: proposal.status,
          expectedStrategyRevision: proposal.expectedStrategyRevision,
          expiresAt: proposal.expiresAt,
          summary: proposal.summary,
          nextAction: '请在右侧「AI 策划协同」栏或 Content Studio「账号策划」中核对字段差异并人工确认应用。',
        };
      } catch (error) {
        return toolError(
          typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'strategy-draft-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };

  const patchStrategyTool: WewriteToolDefinition = {
    name: 'studio_strategy_patch',
    description:
      '对当前工作账号的定位字段、内容主轴比例或单个栏目进行受保护的局部修改并保存为待确认草案（只改动显式传入的对象，未提及的定位字段、主轴和栏目原样保留，绝不直接写入正式策略）。修改主轴比例时启用主轴合计必须仍为 100%。',
    timeoutMs: 15000,
    parameters: jsonSchema(
      {
        ...revisionParameters,
        summary: { type: 'string', description: '本次局部修改的简明摘要' },
        reason: { type: 'string', description: '为什么做这次修改' },
        fields: {
          type: 'object',
          description: '可选：仅传入需要修改的定位字段子集（position/readers/persona/value/advantage/tone/boundaries/goals）',
        },
        axes: {
          type: 'array',
          description: '可选：按主轴 id 局部修改名称/比例/启停，或新增主轴，例如 [{ id, percent }]',
          items: { type: 'object' },
        },
        columns: {
          type: 'array',
          description: '可选：按栏目 id 局部修改名称/内容方向/所属主轴/启停，或新增栏目，例如 [{ id, name, direction }]',
          items: { type: 'object' },
        },
      },
      ['summary'],
    ),
    output: {
      schema: jsonSchema({
        ok: { type: 'boolean' }, proposalId: { type: 'string' },
        accountName: { type: 'string' }, error: { type: 'object' },
      }, ['ok']),
      presentationMeta: patchMeta,
      render: (_args, value) => {
        const rec = asArgsRecord(value);
        if (rec.ok !== true) return textBlocks(String(asArgsRecord(rec.error).message ?? '策略局部修改失败'));
        const changed = Array.isArray(rec.changedFields) ? rec.changedFields.join('、') : '';
        return textBlocks(
          `已完成「${String(rec.accountName ?? '')}」定位与栏目的局部修改（草案 v${String(rec.contentRevision)}，其余未提及内容保持不变）${changed ? `：${changed}` : ''}。proposalId=${String(rec.proposalId)}，contentRevision=${String(rec.contentRevision)}。请在协同面板核对差异并确认应用。`,
        );
      },
    },
    async execute(args: unknown, exec: ToolRunContext) {
      const record = asArgsRecord(args);
      try {
        const patchInput: StrategyPatchInput = {
          ...revision(record),
          summary: typeof record.summary === 'string' ? record.summary : '',
          ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
          ...(record.fields && typeof record.fields === 'object' ? { fields: record.fields as StrategyPatchInput['fields'] } : {}),
          ...(Array.isArray(record.axes) ? { axes: record.axes as StrategyPatchInput['axes'] } : {}),
          ...(Array.isArray(record.columns) ? { columns: record.columns as StrategyPatchInput['columns'] } : {}),
        };
        const proposal = await assistant.patchStrategyProposal(() => sessionId(exec), patchInput);
        return {
          ok: true,
          proposalId: proposal.id,
          accountId: proposal.account_id,
          contentRevision: proposal.contentRevision,
          accountName: proposal.accountName,
          status: proposal.status,
          summary: proposal.summary,
          changedFields: proposal.changedFields ?? [],
          expiresAt: proposal.expiresAt,
          nextAction: '请在右侧「AI 策划协同」栏核对局部变更差异并确认应用。',
        };
      } catch (error) {
        return toolError(
          typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'strategy-patch-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };

  const draftLaunchTool: WewriteToolDefinition = {
    name: 'studio_launch_plan_draft',
    description:
      '为 Content Studio 当前选定工作账号生成「起步计划与排期预览」待确认草案（可关联刚生成的 strategyProposalId）。不会直接写入正式起步计划或内容排期，须人工核对确认。',
    timeoutMs: 15000,
    parameters: jsonSchema(
      {
        ...revisionParameters,
        summary: { type: 'string', description: '可选：起步计划说明' },
        reason: { type: 'string', description: '可选：修改或规划原因' },
        plan: {
          type: 'object',
          description:
            `符合 launchPlan 规范的对象：{ cycleDays: 7|14|30|90, startDate: "YYYY-MM-DD", weeklyFrequency: 1-21, articleCount: 1-180, goal, stages: string[], instructions, source: { template: "manual"|"single"|"matrix", version, mode: "manual"|"template"|"ai" }, articles: [{ id, title, axisId, columnId, readers, angle, objective, evidence, format, stage, status: "planned"|"ready" }] }。single 的登记版本为「${LAUNCH_TEMPLATES.single.version}」，matrix 为「${LAUNCH_TEMPLATES.matrix.version}」。version 是来源模板版本，与草案修订号无关。`,
        },
      },
      ['plan'],
    ),
    output: {
      schema: jsonSchema({
        ok: { type: 'boolean' }, proposalId: { type: 'string' },
        accountName: { type: 'string' }, error: { type: 'object' },
      }, ['ok']),
      presentationMeta: draftMeta,
      render: (_args, value) => {
        const rec = asArgsRecord(value);
        if (rec.ok !== true) return textBlocks(String(asArgsRecord(rec.error).message ?? '起步计划草案校验失败'));
        return textBlocks(
          `已为账号「${String(rec.accountName ?? '')}」保存起步计划与 ${String(rec.scheduleCount ?? 0)} 条排期预览，proposalId=${String(rec.proposalId)}，contentRevision=${String(rec.contentRevision)}。请在 Content Studio「账号策划」核对并确认。`,
        );
      },
    },
    async execute(args: unknown, exec: ToolRunContext) {
      const record = asArgsRecord(args);
      try {
        const proposal = await assistant.draftLaunchPlanProposal(() => sessionId(exec), {
          ...revision(record),
          ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
          ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
          plan: record.plan,
        });
        return {
          ok: true,
          proposalId: proposal.id,
          accountId: proposal.account_id,
          contentRevision: proposal.contentRevision,
          accountName: proposal.accountName,
          status: proposal.status,
          hasStrategy: Boolean(proposal.strategy),
          scheduleCount: proposal.schedulePreview.length,
          schedulePreview: proposal.schedulePreview.slice(0, 12),
          expiresAt: proposal.expiresAt,
          nextAction: '请在右侧「AI 策划协同」栏或 Content Studio「账号策划」中核对起号计划与排期预览后确认应用。',
        };
      } catch (error) {
        return toolError(
          typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'launch-draft-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };

  const patchLaunchTool: WewriteToolDefinition = {
    name: 'studio_launch_plan_patch',
    description:
      '对当前工作账号的起号计划单篇文章、起始日期或发布频率做受保护的局部修改，自动重算建议排期预览并保存为待确认草案（未提及的其他篇目原样保留，绝不直接写入正式计划或排期）。',
    timeoutMs: 15000,
    parameters: jsonSchema({
      ...revisionParameters,
      summary: { type: 'string', description: '本次局部修改摘要' },
      reason: { type: 'string', description: '修改原因说明' },
      cycleDays: { type: 'integer', description: '可选：7 / 14 / 30 / 90' },
      startDate: { type: 'string', description: '可选：起始发布日期 YYYY-MM-DD' },
      weeklyFrequency: { type: 'integer', description: '可选：每周发布篇数 1-21' },
      articleCount: { type: 'integer', description: '可选：计划篇数 1-180' },
      goal: { type: 'string', description: '可选：起号目标' },
      instructions: { type: 'string', description: '可选：执行说明' },
      stages: { type: 'array', items: { type: 'string' }, description: '可选：起号阶段列表' },
      articles: {
        type: 'array',
        description: '可选：按文章 id 局部更新单篇（仅传入需改动字段），或新增篇目',
        items: { type: 'object' },
      },
      removeArticleIds: {
        type: 'array',
        items: { type: 'string' },
        description: '可选：移除的篇目 id 列表',
      },
    }),
    output: {
      schema: jsonSchema({
        ok: { type: 'boolean' }, proposalId: { type: 'string' },
        accountName: { type: 'string' }, error: { type: 'object' },
      }, ['ok']),
      presentationMeta: patchMeta,
      render: (_args, value) => {
        const rec = asArgsRecord(value);
        if (rec.ok !== true) return textBlocks(String(asArgsRecord(rec.error).message ?? '起号计划局部修改失败'));
        const changed = Array.isArray(rec.changedFields) ? rec.changedFields.join('、') : '';
        return textBlocks(
          `已完成「${String(rec.accountName ?? '')}」起号计划局部修改（草案 v${String(rec.contentRevision)}，已刷新 ${String(rec.scheduleCount ?? 0)} 条建议排期，其余篇目未变）${changed ? `：${changed}` : ''}。proposalId=${String(rec.proposalId)}，contentRevision=${String(rec.contentRevision)}。请在协同面板核对并确认。`,
        );
      },
    },
    async execute(args: unknown, exec: ToolRunContext) {
      const record = asArgsRecord(args);
      try {
        const patchInput: LaunchPlanPatchInput = {
          ...revision(record),
          ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
          ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
          ...(record.cycleDays !== undefined ? { cycleDays: coerceInteger(record.cycleDays) as LaunchPlanPatchInput['cycleDays'] } : {}),
          ...(typeof record.startDate === 'string' ? { startDate: record.startDate } : {}),
          ...(record.weeklyFrequency !== undefined ? { weeklyFrequency: coerceInteger(record.weeklyFrequency) } : {}),
          ...(record.articleCount !== undefined ? { articleCount: coerceInteger(record.articleCount) } : {}),
          ...(typeof record.goal === 'string' ? { goal: record.goal } : {}),
          ...(typeof record.instructions === 'string' ? { instructions: record.instructions } : {}),
          ...(Array.isArray(record.stages) ? { stages: record.stages.map(String) } : {}),
          ...(Array.isArray(record.articles) ? { articles: record.articles as LaunchPlanPatchInput['articles'] } : {}),
          ...(Array.isArray(record.removeArticleIds) ? { removeArticleIds: record.removeArticleIds.map(String) } : {}),
        };
        const proposal = await assistant.patchLaunchPlanProposal(() => sessionId(exec), patchInput);
        return {
          ok: true,
          proposalId: proposal.id,
          accountId: proposal.account_id,
          contentRevision: proposal.contentRevision,
          accountName: proposal.accountName,
          status: proposal.status,
          summary: proposal.summary,
          changedFields: proposal.changedFields ?? [],
          scheduleCount: proposal.schedulePreview.length,
          schedulePreview: proposal.schedulePreview.slice(0, 12),
          expiresAt: proposal.expiresAt,
          nextAction: '请在右侧「AI 策划协同」栏核对局部变更与排期预览后确认应用。',
        };
      } catch (error) {
        return toolError(
          typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'launch-patch-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };

  const previewScheduleTool: WewriteToolDefinition = {
    name: 'studio_schedule_preview',
    description: '只读预览当前账号待确认 AI 起步计划草案的建议排期日期与篇目列表，不写入正式内容排期。',
    timeoutMs: 15000,
    parameters: jsonSchema({
      proposalId: { type: 'string', description: '可选：指定待确认草案 ID；省略时取当前账号最新包含起步计划的待确认草案' },
    }),
    output: {
      schema: jsonSchema({ ok: { type: 'boolean' } }, ['ok']),
      render: (_args, value) => {
        const rec = asArgsRecord(value);
        if (rec.ok !== true) return textBlocks(String(asArgsRecord(rec.error).message ?? '无法生成排期预览'));
        const items = Array.isArray(rec.items) ? rec.items : [];
        const lines = items.slice(0, 10).map((raw, i) => {
          const item = asArgsRecord(raw);
          return `${i + 1}. ${String(item.date ?? '')} ${String(item.time ?? '')} · ${String(item.title ?? '')}`;
        });
        return textBlocks(
          [`排期预览（共 ${String(rec.totalArticles ?? items.length)} 篇，只读未写入）：`, ...lines].join('\n'),
        );
      },
    },
    async execute(args: unknown, exec: ToolRunContext) {
      const record = asArgsRecord(args);
      try {
        const preview = await assistant.previewScheduleForProposal(() => sessionId(exec), {
          ...(typeof record.proposalId === 'string' && record.proposalId.trim()
            ? { proposalId: record.proposalId.trim() }
            : {}),
        });
        return { ok: true, ...preview };
      } catch (error) {
        return toolError(
          typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'schedule-preview-failed',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  };

  return [readTool, draftStrategyTool, patchStrategyTool, draftLaunchTool, patchLaunchTool, previewScheduleTool];
}
