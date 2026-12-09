import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AccountId, type AccountProfile } from '../shared/accounts';
import { suggestLaunchDates } from '../shared/calendar-suggestions';
import type { CalendarBook } from '../shared/editorial-calendar';
import { launchPlan, type LaunchArticle, type LaunchBook, type LaunchPlan, type StoredLaunchPlan } from '../shared/launch-plan';
import { currentTemplateReplacement } from '../shared/launch-templates';
import { validStrategy, type Axis, type Column, type StoredStrategy, type Strategy } from '../shared/strategy';
import {
  nativeSessionId,
  planningStageSchema,
  strategyAssistantCommands,
  strategyProposalSchema,
  type PlanningStage,
  type ProposalScheduleItem,
  type StrategyAssistantApplyInput,
  type StrategyAssistantCommand,
  type StrategyAssistantOverview,
  type StrategyBoundSessionInfo,
  type StrategyChatStatus,
  type StrategyProposal,
  type StrategyProposalApplyResult,
  type StrategySessionStatus,
} from '../shared/strategy-assistant';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { WewriteServiceError } from './service-errors';

const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;
interface ProposalRevision {
  proposalId?: string;
  contentRevision?: number;
}
type SessionSource = () => string;

export interface StrategyPatchInput extends ProposalRevision {
  summary: string;
  reason?: string;
  fields?: Partial<Pick<Strategy, 'position' | 'readers' | 'persona' | 'value' | 'advantage' | 'tone' | 'boundaries' | 'goals'>>;
  axes?: Array<{ id: string; name?: string; active?: boolean; percent?: number }>;
  columns?: Array<{ id: string; name?: string; active?: boolean; direction?: string; axisId?: string }>;
}

export interface LaunchPlanPatchInput extends ProposalRevision {
  summary?: string;
  reason?: string;
  cycleDays?: LaunchPlan['cycleDays'];
  startDate?: string;
  weeklyFrequency?: number;
  articleCount?: number;
  goal?: string;
  instructions?: string;
  stages?: string[];
  articles?: Array<Partial<LaunchArticle> & { id: string }>;
  removeArticleIds?: string[];
}

export const strategyProposalSpec = {
  name: 'dsh_studio_strategy_proposals',
  version: 1,
  tables: { proposals: { valueSchema: strategyProposalSchema } },
} as const;

// Legacy strings were written by the first tool read. They reserve the original
// account but cannot authorize tools until the user explicitly confirms it.
const explicitBinding = z.strictObject({
  account_id: AccountId,
  boundAt: z.iso.datetime(),
  label: z.string().trim().max(120).optional(),
  stage: planningStageSchema.optional(),
  lastActiveAt: z.iso.datetime().optional(),
});
const accountTaskStateSchema = z.strictObject({
  lastStage: planningStageSchema,
  lastSessionId: nativeSessionId.nullable(),
  updatedAt: z.iso.datetime(),
});
export const strategySessionSpec = {
  name: 'dsh_studio_strategy_sessions',
  version: 1,
  tables: {
    accounts: { valueSchema: z.union([explicitBinding, AccountId]) },
    tasks: { valueSchema: accountTaskStateSchema },
  },
} as const;

export interface StrategyAssistantDeps {
  readonly displayAccountName: (id: string) => string | undefined;
  readonly nativeSessionAvailable: (id: string) => Promise<boolean>;
  readonly domains: StorageDomainService;
  readonly serialize: <T>(action: () => Promise<T>) => Promise<T>;
  readonly currentAccount: () => string | null;
  readonly activeAccountProfile: (accountId: string) => AccountProfile;
  readonly agentToolsEnabled: () => boolean;
  readonly readStrategy: (accountId: string) => Promise<StoredStrategy | null>;
  readonly saveStrategy: (accountId: string, revision: number, strategy: Strategy) => Promise<StoredStrategy>;
  readonly readLaunchBook: (accountId: string) => Promise<LaunchBook>;
  readonly saveLaunchPlan: (accountId: string, revision: number, strategyRevision: number, plan: LaunchPlan) => Promise<LaunchBook>;
  readonly confirmLaunchPlan: (accountId: string, revision: number) => Promise<LaunchBook>;
  readonly readCalendar: (accountId: string) => Promise<CalendarBook>;
  readonly importCalendar: (accountId: string, calendarRevision: number, planId: string, planRevision: number) => Promise<CalendarBook>;
  readonly now?: () => Date;
}

const STRATEGY_FIELD_NAMES: Record<keyof Pick<Strategy, 'position' | 'readers' | 'persona' | 'value' | 'advantage' | 'tone' | 'boundaries' | 'goals'>, string> = {
  position: '一句话定位',
  readers: '目标读者',
  persona: '账号人设',
  value: '核心价值',
  advantage: '差异化优势',
  tone: '写作基调',
  boundaries: '内容边界',
  goals: '运营目标',
};

function emptyAppliedSteps() {
  return {
    strategyRevision: null,
    launchPlanId: null,
    launchPlanRevision: null,
    launchConfirmed: false,
    calendarImportedCount: null,
    lastError: null,
  };
}

function buildSchedulePreview(plan: LaunchPlan): ProposalScheduleItem[] {
  const slots = suggestLaunchDates(plan);
  return plan.articles.map((article, index) => ({
    articleId: article.id,
    title: article.title,
    date: slots[index]?.date ?? plan.startDate,
    time: slots[index]?.time ?? '09:00',
    axisId: article.axisId,
    columnId: article.columnId,
    stage: article.stage,
  }));
}

function validatePlanAgainstStrategy(plan: LaunchPlan, strategy: Strategy) {
  const activeAxes = new Set(strategy.axes.filter((a) => a.active).map((a) => a.id));
  const activeColumns = new Map(strategy.columns.filter((c) => c.active).map((c) => [c.id, c.axisId]));
  for (const [index, row] of plan.articles.entries()) {
    if (row.axisId && !activeAxes.has(row.axisId)) {
      throw new WewriteServiceError('proposal-invalid', `第 ${index + 1} 篇文章引用的内容主轴未启用或不存在`);
    }
    if (row.columnId && activeColumns.get(row.columnId) !== row.axisId) {
      throw new WewriteServiceError('proposal-invalid', `第 ${index + 1} 篇文章引用的栏目不属于对应主轴或未启用`);
    }
    if (row.stage && !plan.stages.includes(row.stage)) {
      throw new WewriteServiceError('proposal-invalid', `第 ${index + 1} 篇文章的阶段名称不在 stages 列表中`);
    }
  }
}

function defaultSessionLabel(accountName: string, stage: PlanningStage): string {
  const suffix = stage === 'launch' ? '起号计划策划' : stage === 'schedule' ? '排期调整' : '账号策划';
  return `${accountName} · ${suffix}`;
}

/**
 * 历史主轴与栏目只能停用、不能删除（保护历史文章/起号计划/排期引用）。
 * 当 AI 提交重构型完整策略草案省略了历史主轴或栏目时，自动以 active:false 保留，
 * 避免草案生成阶段通过、人工确认应用阶段才报「历史主轴和栏目只能停用」而卡死。
 */
function preserveHistoricalAxesAndColumns(previous: Strategy | null, next: Strategy): {
  strategy: Strategy;
  deactivatedAxes: Axis[];
  deactivatedColumns: Column[];
} {
  if (!previous) return { strategy: next, deactivatedAxes: [], deactivatedColumns: [] };
  const nextAxisIds = new Set(next.axes.map((a) => a.id));
  const nextColIds = new Set(next.columns.map((c) => c.id));
  const deactivatedAxes: Axis[] = [];
  const deactivatedColumns: Column[] = [];

  for (const oldAxis of previous.axes) {
    if (!nextAxisIds.has(oldAxis.id)) {
      deactivatedAxes.push({ ...oldAxis, active: false, percent: 0 });
    }
  }
  for (const oldCol of previous.columns) {
    if (!nextColIds.has(oldCol.id)) {
      deactivatedColumns.push({ ...oldCol, active: false });
    }
  }
  if (deactivatedAxes.length === 0 && deactivatedColumns.length === 0) {
    return { strategy: next, deactivatedAxes, deactivatedColumns };
  }
  return {
    strategy: {
      ...next,
      axes: [...next.axes, ...deactivatedAxes],
      columns: [...next.columns, ...deactivatedColumns],
    },
    deactivatedAxes,
    deactivatedColumns,
  };
}

export class StrategyAssistantService {
  private handle?: Promise<StorageDomainHandle>;
  private sessions?: Promise<StorageDomainHandle>;

  constructor(private readonly deps: StrategyAssistantDeps) {}

  private nowDate() {
    return this.deps.now?.() ?? new Date();
  }

  private async table() {
    if (!this.handle) {
      this.handle = this.deps.domains.open(strategyProposalSpec);
      void this.handle.catch(() => {
        this.handle = undefined;
      });
    }
    return (await this.handle).table('proposals');
  }

  /** Always binds Agent tool calls to the host-verified active named account (never trusts model-emitted account_id). */
  private requireHostActiveAccount(): AccountProfile {
    const id = this.deps.currentAccount();
    if (!id) {
      throw new WewriteServiceError(
        'studio-account-required',
        '当前处于原工作区，请先在 Content Studio 右上角切换到具体命名工作账号后再进行 AI 策划。',
      );
    }
    return this.deps.activeAccountProfile(id);
  }

  private async sessionDomain() {
    if (!this.sessions) {
      this.sessions = this.deps.domains.open(strategySessionSpec);
      void this.sessions.catch(() => { this.sessions = undefined; });
    }
    return this.sessions;
  }

  private async bindings() {
    return (await this.sessionDomain()).table('accounts');
  }

  private async taskStates() {
    return (await this.sessionDomain()).table('tasks');
  }

  private async touchSessionActivity(accountId: string, sessionId: string, stage?: PlanningStage, label?: string) {
    const table = await this.bindings();
    const row = table.get(sessionId);
    const parsed = row && typeof row !== 'string' ? explicitBinding.safeParse(row) : undefined;
    const nowIso = this.nowDate().toISOString();
    if (parsed?.success && parsed.data.account_id === accountId) {
      const nextStage = stage ?? parsed.data.stage ?? 'strategy';
      await table.put(sessionId, {
        ...parsed.data,
        stage: nextStage,
        ...(label?.trim() ? { label: label.trim().slice(0, 120) } : {}),
        lastActiveAt: nowIso,
      });
    }
    const tasks = await this.taskStates();
    const prev = accountTaskStateSchema.safeParse(tasks.get(accountId));
    await tasks.put(accountId, {
      lastStage: stage ?? (prev.success ? prev.data.lastStage : 'strategy'),
      lastSessionId: sessionId,
      updatedAt: nowIso,
    });
  }

  private async sessionStatusLocked(
    accountId: string,
    sessionId: string,
    bind: boolean,
    meta?: { label?: string; stage?: PlanningStage },
  ): Promise<StrategySessionStatus> {
    if (this.deps.currentAccount() !== accountId) throw new WewriteServiceError('account-switched', '工作账号已切换，请刷新后重试');
    const profile = this.deps.activeAccountProfile(accountId);
    const result = (status: StrategySessionStatus['status']) => ({ sessionId, status, agentToolsEnabled: this.deps.agentToolsEnabled() });
    if (!await this.deps.nativeSessionAvailable(sessionId)) return result('unavailable');
    const table = await this.bindings();
    const row = table.get(sessionId);
    const explicit = row === undefined || typeof row === 'string' ? undefined : explicitBinding.parse(row);
    const owner = typeof row === 'string' ? row : explicit?.account_id;
    if (owner && owner !== accountId) {
      return { ...result('other-account'), otherAccountName: this.deps.displayAccountName(owner) };
    }
    if (explicit) {
      if (bind && (meta?.label || meta?.stage)) {
        await this.touchSessionActivity(accountId, sessionId, meta.stage, meta.label);
      }
      return result('bound');
    }
    if (!bind || !this.deps.agentToolsEnabled()) return result('unbound');
    const nowIso = this.nowDate().toISOString();
    const stage = meta?.stage ?? 'strategy';
    await table.put(sessionId, {
      account_id: accountId,
      boundAt: nowIso,
      lastActiveAt: nowIso,
      stage,
      label: meta?.label?.trim() || defaultSessionLabel(profile.name, stage),
    });
    const tasks = await this.taskStates();
    await tasks.put(accountId, { lastStage: stage, lastSessionId: sessionId, updatedAt: nowIso });
    return result('bound');
  }

  private async saveTaskStateLocked(
    accountId: string,
    input: { stage?: PlanningStage; sessionId?: string | null; label?: string },
  ) {
    if (this.deps.currentAccount() !== accountId) throw new WewriteServiceError('account-switched', '工作账号已切换，请刷新后重试');
    this.deps.activeAccountProfile(accountId);
    const tasks = await this.taskStates();
    const prev = accountTaskStateSchema.safeParse(tasks.get(accountId));
    let nextSessionId = prev.success ? prev.data.lastSessionId : null;
    if (input.sessionId !== undefined) {
      if (input.sessionId === null) {
        nextSessionId = null;
      } else {
        const table = await this.bindings();
        const row = table.get(input.sessionId);
        const explicit = row && typeof row !== 'string' ? explicitBinding.safeParse(row) : undefined;
        if (!explicit?.success || explicit.data.account_id !== accountId) {
          throw new WewriteServiceError('strategy-session-mismatch', '只能将已绑定当前账号的会话设为活跃策划任务');
        }
        nextSessionId = input.sessionId;
        if (input.label?.trim() || input.stage) {
          await table.put(input.sessionId, {
            ...explicit.data,
            ...(input.label?.trim() ? { label: input.label.trim().slice(0, 120) } : {}),
            ...(input.stage ? { stage: input.stage } : {}),
            lastActiveAt: this.nowDate().toISOString(),
          });
        }
      }
    }
    const nextStage = input.stage ?? (prev.success ? prev.data.lastStage : 'strategy');
    const nextState = { lastStage: nextStage, lastSessionId: nextSessionId, updatedAt: this.nowDate().toISOString() };
    await tasks.put(accountId, nextState);
    return nextState;
  }

  private chatStatus(sessionId: string): Promise<StrategyChatStatus> {
    return this.deps.serialize(async () => {
      const accountId = this.deps.currentAccount();
      if (!accountId) {
        return { sessionId, status: 'unavailable', agentToolsEnabled: this.deps.agentToolsEnabled(),
          accountId: null, accountName: null, pendingCount: 0 };
      }
      const accountName = this.deps.activeAccountProfile(accountId).name;
      const status = await this.sessionStatusLocked(accountId, sessionId, false);
      let pendingCount = 0;
      if (status.status === 'bound') {
        const now = this.nowDate().getTime();
        for (const [, row] of (await this.table()).entries()) {
          // The domain validates records on open and put. The badge only needs these three fields.
          const proposal = row as StrategyProposal;
          if (proposal.account_id === accountId && (proposal.status === 'pending' || proposal.status === 'partial')
            && now < Date.parse(proposal.expiresAt)) pendingCount++;
        }
      }
      return { ...status, accountId, accountName, pendingCount };
    });
  }

  private withSession<T>(session: SessionSource, action: (account: AccountProfile, sessionId: string) => Promise<T>) {
    const selectedAtCall = this.deps.currentAccount();
    return this.deps.serialize(async () => {
      if (!this.deps.agentToolsEnabled()) {
        throw new WewriteServiceError('strategy-tools-disabled', 'AI 策划工具已关闭');
      }
      if (selectedAtCall !== this.deps.currentAccount()) {
        throw new WewriteServiceError('account-switched', '工具调用期间工作账号已切换，请重新核对账号');
      }
      const account = this.requireHostActiveAccount();
      const table = await this.bindings();
      const sessionId = session();
      const bound = table.get(sessionId);
      const explicit = bound === undefined || typeof bound === 'string' ? undefined : explicitBinding.parse(bound);
      if (bound !== undefined && (explicit?.account_id ?? bound) !== account.account_id) {
        throw new WewriteServiceError('strategy-session-mismatch', '该原生会话已绑定其他工作账号。请切回原账号，或为当前账号新建会话');
      }
      if (!explicit) {
        throw new WewriteServiceError('strategy-session-unbound', '请先在 Content Studio「账号策划」绑定当前原生会话与工作账号。');
      }
      return action(account, sessionId);
    });
  }

  private isExpired(proposal: StrategyProposal) {
    return this.nowDate().getTime() >= Date.parse(proposal.expiresAt);
  }

  private checkExpiry(proposal: StrategyProposal) {
    if (this.isExpired(proposal)) throw new WewriteServiceError('proposal-expired', '草案已超过 24 小时有效期，请重新生成');
  }

  private async listForAccount(accountId: string): Promise<StrategyProposal[]> {
    const table = await this.table();
    const rows: StrategyProposal[] = [];
    for (const [, raw] of table.entries()) {
      const parsed = strategyProposalSchema.safeParse(raw);
      if (parsed.success && parsed.data.account_id === accountId) {
        rows.push(parsed.data);
      }
    }
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  private async loadProposal(accountId: string, proposalId: string): Promise<StrategyProposal> {
    const raw = (await this.table()).get(proposalId);
    if (!raw) throw new WewriteServiceError('proposal-not-found', '未找到对应的 AI 策划草案');
    const parsed = strategyProposalSchema.parse(raw);
    if (parsed.account_id !== accountId) {
      throw new WewriteServiceError('proposal-account-mismatch', '该 AI 策划草案不属于当前工作账号，已拦截跨账号写入');
    }
    return parsed;
  }

  private async proposalToRevise(accountId: string, sessionId: string, edit: ProposalRevision) {
    if (edit.proposalId === undefined) {
      if (edit.contentRevision !== undefined) throw new WewriteServiceError('proposal-invalid', '修改草案须同时提供草案 ID 和内容版本');
      return null;
    }
    const proposal = await this.loadProposal(accountId, edit.proposalId);
    this.checkExpiry(proposal);
    if (proposal.status !== 'pending') throw new WewriteServiceError('proposal-locked', '该草案已处理，请重新生成草案');
    if (proposal.sessionId !== sessionId) throw new WewriteServiceError('proposal-session-mismatch', '请回到生成该草案的原生会话修改，或生成一份新草案');
    if (edit.contentRevision !== proposal.contentRevision) {
      throw new WewriteServiceError('proposal-revision-conflict', '请先读取草案的最新内容版本，再提交修改');
    }
    return proposal;
  }

  // ── Agent Tool Operations (always host-bound to active named account) ──────

  async readCurrentAccountContext(session: SessionSource) {
    return this.withSession(session, async (account, sessionId) => {
      const [strategy, launchBook, calendar, proposals] = await Promise.all([
        this.deps.readStrategy(account.account_id),
        this.deps.readLaunchBook(account.account_id),
        this.deps.readCalendar(account.account_id),
        this.listForAccount(account.account_id),
      ]);
      const pendingProposals = proposals
        .filter((p) => (p.status === 'pending' || p.status === 'partial') && !this.isExpired(p))
        .map((p) => ({
          id: p.id,
          contentRevision: p.contentRevision,
          canReviseHere: p.sessionId === sessionId && p.status === 'pending',
          status: p.status,
          summary: p.summary,
          hasStrategy: Boolean(p.strategy),
          hasLaunchPlan: Boolean(p.launchPlan),
          scheduleCount: p.schedulePreview.length,
          ...(p.strategy ? {
            strategyAxes: p.strategy.axes.map((a) => ({ id: a.id, name: a.name, active: a.active, percent: a.percent })),
            strategyColumns: p.strategy.columns.map((c) => ({ id: c.id, name: c.name, active: c.active, axisId: c.axisId, direction: c.direction })),
          } : {}),
          ...(p.launchPlan ? {
            launchStartDate: p.launchPlan.startDate,
            launchArticles: p.launchPlan.articles.map((a) => ({ id: a.id, title: a.title, axisId: a.axisId, columnId: a.columnId, stage: a.stage })),
          } : {}),
          updatedAt: p.updatedAt,
          expiresAt: p.expiresAt,
        }));
      return {
        account: {
          name: account.name,
          track: account.track,
          platform: account.platform,
        },
        strategy: strategy
          ? {
              revision: strategy.revision,
              updatedAt: strategy.updatedAt,
              ...strategy.strategy,
            }
          : null,
        launchPlan: launchBook.current
          ? {
              id: launchBook.current.id,
              revision: launchBook.current.revision,
              status: launchBook.current.status,
              strategyRevision: launchBook.current.strategyRevision,
              cycleDays: launchBook.current.plan.cycleDays,
              startDate: launchBook.current.plan.startDate,
              weeklyFrequency: launchBook.current.plan.weeklyFrequency,
              articleCount: launchBook.current.plan.articleCount,
              goal: launchBook.current.plan.goal,
              stages: launchBook.current.plan.stages,
              articlesCount: launchBook.current.plan.articles.length,
              articles: launchBook.current.plan.articles.map((a) => ({
                id: a.id,
                title: a.title,
                axisId: a.axisId,
                columnId: a.columnId,
                stage: a.stage,
                status: a.status,
              })),
            }
          : null,
        calendar: {
          revision: calendar.revision,
          itemCount: calendar.items.length,
          upcoming: calendar.items.slice(0, 8).map((row) => ({
            title: row.title,
            date: row.date,
            time: row.time,
            status: row.status,
          })),
        },
        pendingProposals,
      };
    });
  }

  async draftStrategyProposal(session: SessionSource, input: ProposalRevision & { summary: string; strategy: unknown; reason?: string }): Promise<StrategyProposal> {
    return this.withSession(session, async (account, sessionId) => {
      const parsedInitial = validStrategy.safeParse(input.strategy);
      if (!parsedInitial.success) {
        const msg = parsedInitial.error.issues.map((i) => `${i.path.join('.') || 'strategy'}: ${i.message}`).join('；');
        throw new WewriteServiceError('proposal-invalid', `策略草案未通过业务规则校验：${msg}`);
      }
      const existing = await this.proposalToRevise(account.account_id, sessionId, input);
      const [currentStrategy, launchBook] = await Promise.all([
        this.deps.readStrategy(account.account_id),
        this.deps.readLaunchBook(account.account_id),
      ]);
      const preserved = preserveHistoricalAxesAndColumns(currentStrategy?.strategy ?? null, parsedInitial.data);
      const parsedStrategy = validStrategy.safeParse(preserved.strategy);
      if (!parsedStrategy.success) {
        const msg = parsedStrategy.error.issues.map((i) => `${i.path.join('.') || 'strategy'}: ${i.message}`).join('；');
        throw new WewriteServiceError('proposal-invalid', `保留历史停用主轴与栏目后未通过策略校验：${msg}`);
      }
      const now = this.nowDate();
      const nowIso = now.toISOString();
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 1000) : undefined;
      if (existing) {
        if (existing.launchPlan) validatePlanAgainstStrategy(existing.launchPlan, parsedStrategy.data);
        const revised = strategyProposalSchema.parse({
          ...existing,
          strategy: parsedStrategy.data,
          summary: input.summary.trim() || existing.summary,
          ...(reason ? { changeReason: reason } : {}),
          contentRevision: existing.contentRevision + 1,
          updatedAt: nowIso,
        });
        await (await this.table()).put(revised.id, revised);
        await this.touchSessionActivity(account.account_id, sessionId, 'strategy');
        return revised;
      }
      const proposal = strategyProposalSchema.parse({
        id: randomUUID(),
        sessionId,
        account_id: account.account_id,
        accountName: account.name,
        status: 'pending',
        expectedStrategyRevision: currentStrategy?.revision ?? 0,
        expectedLaunchRevision: launchBook.current?.revision ?? 0,
        summary: input.summary.trim() || `为「${account.name}」生成的新版账号策划方案草案`,
        ...(reason ? { changeReason: reason } : {}),
        strategy: parsedStrategy.data,
        launchPlan: null,
        schedulePreview: [],
        appliedSteps: emptyAppliedSteps(),
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
      });
      await (await this.table()).put(proposal.id, proposal);
      await this.touchSessionActivity(account.account_id, sessionId, 'strategy');
      return proposal;
    });
  }

  /** Protected partial revision of strategy: preserves all unmentioned fields, axes and columns intact. */
  async patchStrategyProposal(session: SessionSource, input: StrategyPatchInput): Promise<StrategyProposal> {
    return this.withSession(session, async (account, sessionId) => {
      const existing = await this.proposalToRevise(account.account_id, sessionId, input);
      const [currentStrategy, launchBook] = await Promise.all([
        this.deps.readStrategy(account.account_id),
        this.deps.readLaunchBook(account.account_id),
      ]);
      const baseStrategy = existing?.strategy ?? currentStrategy?.strategy ?? null;
      if (!baseStrategy) {
        throw new WewriteServiceError(
          'strategy-required',
          '当前账号尚无策略基准，请先生成完整的定位与栏目草案后再做局部修改。',
        );
      }

      const changedFields: string[] = [];
      const next: Strategy = {
        ...baseStrategy,
        axes: baseStrategy.axes.map((a) => ({ ...a })),
        columns: baseStrategy.columns.map((c) => ({ ...c })),
        source: { ...baseStrategy.source },
      };

      if (input.fields) {
        for (const key of Object.keys(STRATEGY_FIELD_NAMES) as Array<keyof typeof STRATEGY_FIELD_NAMES>) {
          const val = input.fields[key];
          if (typeof val === 'string' && val !== next[key]) {
            next[key] = val;
            changedFields.push(`定位字段：${STRATEGY_FIELD_NAMES[key]}`);
          }
        }
      }

      if (Array.isArray(input.axes) && input.axes.length > 0) {
        for (const patch of input.axes) {
          const idx = next.axes.findIndex((a) => a.id === patch.id);
          if (idx >= 0) {
            const prev = next.axes[idx];
            const updated: Axis = {
              id: prev.id,
              name: typeof patch.name === 'string' ? patch.name : prev.name,
              active: typeof patch.active === 'boolean' ? patch.active : prev.active,
              percent: typeof patch.percent === 'number' ? patch.percent : prev.percent,
            };
            if (updated.name !== prev.name || updated.active !== prev.active || updated.percent !== prev.percent) {
              next.axes[idx] = updated;
              changedFields.push(`内容主轴：${updated.name}（${prev.percent}% -> ${updated.percent}%）`);
            }
          } else {
            if (!patch.name) {
              throw new WewriteServiceError('proposal-invalid', `新增主轴 ${patch.id} 必须提供名称`);
            }
            const added: Axis = {
              id: patch.id,
              name: patch.name,
              active: patch.active ?? true,
              percent: patch.percent ?? 0,
            };
            next.axes.push(added);
            changedFields.push(`新增主轴：${added.name}（${added.percent}%）`);
          }
        }
      }

      if (Array.isArray(input.columns) && input.columns.length > 0) {
        for (const patch of input.columns) {
          const idx = next.columns.findIndex((c) => c.id === patch.id);
          if (idx >= 0) {
            const prev = next.columns[idx];
            const updated: Column = {
              id: prev.id,
              name: typeof patch.name === 'string' ? patch.name : prev.name,
              active: typeof patch.active === 'boolean' ? patch.active : prev.active,
              direction: typeof patch.direction === 'string' ? patch.direction : prev.direction,
              axisId: typeof patch.axisId === 'string' ? patch.axisId : prev.axisId,
            };
            if (
              updated.name !== prev.name ||
              updated.active !== prev.active ||
              updated.direction !== prev.direction ||
              updated.axisId !== prev.axisId
            ) {
              next.columns[idx] = updated;
              changedFields.push(`栏目修改：${prev.name}${updated.name !== prev.name ? ` -> ${updated.name}` : ''}`);
            }
          } else {
            if (!patch.name || !patch.axisId) {
              throw new WewriteServiceError('proposal-invalid', `新增栏目 ${patch.id} 必须提供名称与所属主轴 id`);
            }
            const added: Column = {
              id: patch.id,
              name: patch.name,
              active: patch.active ?? true,
              direction: patch.direction ?? '',
              axisId: patch.axisId,
            };
            next.columns.push(added);
            changedFields.push(`新增栏目：${added.name}`);
          }
        }
      }

      if (changedFields.length === 0) {
        throw new WewriteServiceError('proposal-invalid', '未检测到任何实际变更，请指定需要调整的定位字段、主轴比例或栏目内容。');
      }

      const parsedStrategy = validStrategy.safeParse(next);
      if (!parsedStrategy.success) {
        const msg = parsedStrategy.error.issues.map((i) => `${i.path.join('.') || 'strategy'}: ${i.message}`).join('；');
        throw new WewriteServiceError('proposal-invalid', `局部修改后的策略未通过业务规则校验：${msg}`);
      }

      const now = this.nowDate();
      const nowIso = now.toISOString();
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 1000) : undefined;

      if (existing) {
        if (existing.launchPlan) validatePlanAgainstStrategy(existing.launchPlan, parsedStrategy.data);
        const revised = strategyProposalSchema.parse({
          ...existing,
          strategy: parsedStrategy.data,
          summary: input.summary.trim() || existing.summary,
          ...(reason ? { changeReason: reason } : {}),
          changedFields: changedFields.slice(0, 80),
          contentRevision: existing.contentRevision + 1,
          updatedAt: nowIso,
        });
        await (await this.table()).put(revised.id, revised);
        await this.touchSessionActivity(account.account_id, sessionId, 'strategy');
        return revised;
      }

      const proposal = strategyProposalSchema.parse({
        id: randomUUID(),
        sessionId,
        account_id: account.account_id,
        accountName: account.name,
        status: 'pending',
        expectedStrategyRevision: currentStrategy?.revision ?? 0,
        expectedLaunchRevision: launchBook.current?.revision ?? 0,
        summary: input.summary.trim() || `局部调整「${account.name}」的定位与栏目策略`,
        ...(reason ? { changeReason: reason } : {}),
        changedFields: changedFields.slice(0, 80),
        strategy: parsedStrategy.data,
        launchPlan: null,
        schedulePreview: [],
        appliedSteps: emptyAppliedSteps(),
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
      });
      await (await this.table()).put(proposal.id, proposal);
      await this.touchSessionActivity(account.account_id, sessionId, 'strategy');
      return proposal;
    });
  }

  async draftLaunchPlanProposal(session: SessionSource, input: ProposalRevision & {
    summary?: string;
    reason?: string;
    plan: unknown;
  }): Promise<StrategyProposal> {
    return this.withSession(session, async (account, sessionId) => {
      const parsedPlan = launchPlan.safeParse(input.plan);
      if (!parsedPlan.success) {
        const msg = parsedPlan.error.issues.map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`).join('；');
        throw new WewriteServiceError('proposal-invalid', `起步计划草案未通过校验：${msg}`);
      }
      const [currentStrategy, launchBook] = await Promise.all([
        this.deps.readStrategy(account.account_id),
        this.deps.readLaunchBook(account.account_id),
      ]);
      const table = await this.table();
      const existing = await this.proposalToRevise(account.account_id, sessionId, input);
      const referenceStrategy = existing?.strategy ?? currentStrategy?.strategy ?? null;
      if (!referenceStrategy) {
        throw new WewriteServiceError(
          'strategy-required',
          '当前账号尚无账号定位与栏目策略，请先调用 studio_strategy_draft 生成策略草案或先保存策略。',
        );
      }
      const previousSource = launchBook.current?.status === 'archived' ? undefined : launchBook.current?.plan.source;
      const replacement = currentTemplateReplacement(parsedPlan.data.source, previousSource);
      if (replacement) throw new WewriteServiceError('proposal-invalid',
        `「${replacement.label}」运营模板的登记版本为「${replacement.version}」。请核对 source.version 后在同一份草案上提交。`);
      validatePlanAgainstStrategy(parsedPlan.data, referenceStrategy);
      const schedulePreview = buildSchedulePreview(parsedPlan.data);
      const now = this.nowDate();
      const nowIso = now.toISOString();
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 1000) : undefined;

      const next: StrategyProposal = strategyProposalSchema.parse(
        existing
          ? {
              ...existing,
              contentRevision: existing.contentRevision + 1,
              summary: input.summary?.trim() ? input.summary.trim() : existing.summary,
              ...(reason ? { changeReason: reason } : {}),
              launchPlan: parsedPlan.data,
              schedulePreview,
              updatedAt: nowIso,
            }
          : {
              id: randomUUID(),
              sessionId,
              account_id: account.account_id,
              accountName: account.name,
              status: 'pending',
              expectedStrategyRevision: currentStrategy?.revision ?? 0,
              expectedLaunchRevision: launchBook.current?.revision ?? 0,
              summary: input.summary?.trim() || `为「${account.name}」生成的起步计划与排期草案`,
              ...(reason ? { changeReason: reason } : {}),
              strategy: null,
              launchPlan: parsedPlan.data,
              schedulePreview,
              appliedSteps: emptyAppliedSteps(),
              createdAt: nowIso,
              updatedAt: nowIso,
              expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
            },
      );
      await table.put(next.id, next);
      await this.touchSessionActivity(account.account_id, sessionId, 'launch');
      return next;
    });
  }

  /** Protected partial revision of launch plan & schedule preview: preserves all untouched articles and settings. */
  async patchLaunchPlanProposal(session: SessionSource, input: LaunchPlanPatchInput): Promise<StrategyProposal> {
    return this.withSession(session, async (account, sessionId) => {
      const existing = await this.proposalToRevise(account.account_id, sessionId, input);
      const [currentStrategy, launchBook] = await Promise.all([
        this.deps.readStrategy(account.account_id),
        this.deps.readLaunchBook(account.account_id),
      ]);
      const referenceStrategy = existing?.strategy ?? currentStrategy?.strategy ?? null;
      if (!referenceStrategy) {
        throw new WewriteServiceError('strategy-required', '当前账号尚无定位与栏目策略，请先完成策略配置。');
      }
      const basePlan = existing?.launchPlan ?? (launchBook.current?.status !== 'archived' ? launchBook.current?.plan ?? null : null);
      if (!basePlan) {
        throw new WewriteServiceError('proposal-no-launch-plan', '当前账号尚无起号计划基准，请先生成完整起号计划草案后再局部修改。');
      }

      const changedFields: string[] = [];
      const next: LaunchPlan = {
        ...basePlan,
        stages: [...basePlan.stages],
        source: { ...basePlan.source },
        articles: basePlan.articles.map((a) => ({ ...a })),
      };

      if (input.cycleDays !== undefined && input.cycleDays !== next.cycleDays) {
        changedFields.push(`计划周期：${next.cycleDays}天 -> ${input.cycleDays}天`);
        next.cycleDays = input.cycleDays;
      }
      if (typeof input.startDate === 'string' && input.startDate !== next.startDate) {
        changedFields.push(`起始排期日期：${next.startDate} -> ${input.startDate}`);
        next.startDate = input.startDate;
      }
      if (input.weeklyFrequency !== undefined && input.weeklyFrequency !== next.weeklyFrequency) {
        changedFields.push(`每周频率：${next.weeklyFrequency}篇 -> ${input.weeklyFrequency}篇`);
        next.weeklyFrequency = input.weeklyFrequency;
      }
      if (input.articleCount !== undefined && input.articleCount !== next.articleCount) {
        changedFields.push(`计划篇数：${next.articleCount} -> ${input.articleCount}`);
        next.articleCount = input.articleCount;
      }
      if (typeof input.goal === 'string' && input.goal !== next.goal) {
        changedFields.push('起号目标');
        next.goal = input.goal;
      }
      if (typeof input.instructions === 'string' && input.instructions !== next.instructions) {
        changedFields.push('执行说明');
        next.instructions = input.instructions;
      }
      if (Array.isArray(input.stages) && JSON.stringify(input.stages) !== JSON.stringify(next.stages)) {
        changedFields.push('起号阶段列表');
        next.stages = input.stages;
      }

      if (Array.isArray(input.removeArticleIds) && input.removeArticleIds.length > 0) {
        const toRemove = new Set(input.removeArticleIds);
        const removed = next.articles.filter((a) => toRemove.has(a.id));
        if (removed.length > 0) {
          next.articles = next.articles.filter((a) => !toRemove.has(a.id));
          for (const item of removed) changedFields.push(`移除篇目：${item.title}`);
        }
      }

      if (Array.isArray(input.articles) && input.articles.length > 0) {
        for (const patch of input.articles) {
          const idx = next.articles.findIndex((a) => a.id === patch.id);
          if (idx >= 0) {
            const prev = next.articles[idx];
            const updated: LaunchArticle = {
              ...prev,
              ...(typeof patch.title === 'string' ? { title: patch.title } : {}),
              ...(typeof patch.axisId === 'string' ? { axisId: patch.axisId } : {}),
              ...(typeof patch.columnId === 'string' ? { columnId: patch.columnId } : {}),
              ...(typeof patch.readers === 'string' ? { readers: patch.readers } : {}),
              ...(typeof patch.angle === 'string' ? { angle: patch.angle } : {}),
              ...(typeof patch.objective === 'string' ? { objective: patch.objective } : {}),
              ...(typeof patch.evidence === 'string' ? { evidence: patch.evidence } : {}),
              ...(typeof patch.format === 'string' ? { format: patch.format } : {}),
              ...(typeof patch.stage === 'string' ? { stage: patch.stage } : {}),
              ...(patch.status === 'planned' || patch.status === 'ready' ? { status: patch.status } : {}),
            };
            if (JSON.stringify(updated) !== JSON.stringify(prev)) {
              next.articles[idx] = updated;
              changedFields.push(`篇目修改（第 ${idx + 1} 篇）：${updated.title}`);
            }
          } else {
            const added: LaunchArticle = {
              id: patch.id,
              title: patch.title ?? '',
              axisId: patch.axisId ?? '',
              columnId: patch.columnId ?? '',
              readers: patch.readers ?? '',
              angle: patch.angle ?? '',
              objective: patch.objective ?? '',
              evidence: patch.evidence ?? '',
              format: patch.format ?? '',
              stage: patch.stage ?? next.stages[0] ?? '',
              status: patch.status === 'ready' ? 'ready' : 'planned',
            };
            next.articles.push(added);
            changedFields.push(`新增篇目：${added.title || added.id}`);
          }
        }
      }

      if (changedFields.length === 0) {
        throw new WewriteServiceError('proposal-invalid', '未检测到起号计划的实际变更，请指定需要修改的篇目或排期参数。');
      }

      const parsedPlan = launchPlan.safeParse(next);
      if (!parsedPlan.success) {
        const msg = parsedPlan.error.issues.map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`).join('；');
        throw new WewriteServiceError('proposal-invalid', `局部修改后的起号计划未通过校验：${msg}`);
      }
      const previousSource = launchBook.current?.status === 'archived' ? undefined : launchBook.current?.plan.source;
      const replacement = currentTemplateReplacement(parsedPlan.data.source, previousSource);
      if (replacement) throw new WewriteServiceError('proposal-invalid',
        `「${replacement.label}」运营模板的登记版本为「${replacement.version}」。请核对 source.version 后在同一份草案上提交。`);
      validatePlanAgainstStrategy(parsedPlan.data, referenceStrategy);
      const schedulePreview = buildSchedulePreview(parsedPlan.data);
      const now = this.nowDate();
      const nowIso = now.toISOString();
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 1000) : undefined;
      const stage: PlanningStage = input.startDate !== undefined && !input.articles?.length ? 'schedule' : 'launch';

      const result: StrategyProposal = strategyProposalSchema.parse(
        existing
          ? {
              ...existing,
              contentRevision: existing.contentRevision + 1,
              summary: input.summary?.trim() ? input.summary.trim() : existing.summary,
              ...(reason ? { changeReason: reason } : {}),
              changedFields: changedFields.slice(0, 80),
              launchPlan: parsedPlan.data,
              schedulePreview,
              updatedAt: nowIso,
            }
          : {
              id: randomUUID(),
              sessionId,
              account_id: account.account_id,
              accountName: account.name,
              status: 'pending',
              expectedStrategyRevision: currentStrategy?.revision ?? 0,
              expectedLaunchRevision: launchBook.current?.revision ?? 0,
              summary: input.summary?.trim() || `局部调整「${account.name}」的起号计划与排期`,
              ...(reason ? { changeReason: reason } : {}),
              changedFields: changedFields.slice(0, 80),
              strategy: null,
              launchPlan: parsedPlan.data,
              schedulePreview,
              appliedSteps: emptyAppliedSteps(),
              createdAt: nowIso,
              updatedAt: nowIso,
              expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
            },
      );
      await (await this.table()).put(result.id, result);
      await this.touchSessionActivity(account.account_id, sessionId, stage);
      return result;
    });
  }

  async previewScheduleForProposal(session: SessionSource, input: { proposalId?: string }) {
    return this.withSession(session, async (account) => {
      let target: StrategyProposal | undefined;
      if (input.proposalId) {
        target = await this.loadProposal(account.account_id, input.proposalId);
        this.checkExpiry(target);
        if (target.status !== 'pending' && target.status !== 'partial') {
          throw new WewriteServiceError('proposal-locked', '该草案已处理');
        }
      } else {
        const list = await this.listForAccount(account.account_id);
        target = list.find((p) => (p.status === 'pending' || p.status === 'partial') && p.launchPlan !== null && !this.isExpired(p));
      }
      if (!target || !target.launchPlan) {
        throw new WewriteServiceError(
          'proposal-no-launch-plan',
          '当前账号尚未生成包含起步计划的待确认草案，请先调用 studio_launch_plan_draft。',
        );
      }
      return {
        proposalId: target.id,
        accountName: account.name,
        status: target.status,
        cycleDays: target.launchPlan.cycleDays,
        startDate: target.launchPlan.startDate,
        weeklyFrequency: target.launchPlan.weeklyFrequency,
        totalArticles: target.schedulePreview.length,
        items: target.schedulePreview,
      };
    });
  }

  // ── Studio UI RPC Operations (human-reviewed & confirmed) ──────────────────

  async overview(accountId: string): Promise<StrategyAssistantOverview> {
    return this.deps.serialize(async () => {
      if (this.deps.currentAccount() !== accountId) {
        throw new WewriteServiceError('account-switched', '工作账号已切换，请刷新页面后重试');
      }
      const account = this.deps.activeAccountProfile(accountId);
      const [strategy, launchBook, calendar, proposals, bindings, tasks] = await Promise.all([
        this.deps.readStrategy(accountId),
        this.deps.readLaunchBook(accountId),
        this.deps.readCalendar(accountId),
        this.listForAccount(accountId),
        this.bindings(),
        this.taskStates(),
      ]);

      const now = this.nowDate().getTime();
      const pendingBySession = new Map<string, number>();
      for (const p of proposals) {
        if (p.sessionId && (p.status === 'pending' || p.status === 'partial') && now < Date.parse(p.expiresAt)) {
          pendingBySession.set(p.sessionId, (pendingBySession.get(p.sessionId) ?? 0) + 1);
        }
      }

      const rawBound = [...bindings.entries()]
        .map(([sessionId, row]) => ({ sessionId, binding: explicitBinding.safeParse(row) }))
        .filter(({ binding }) => binding.success && binding.data.account_id === accountId)
        .sort((a, b) => {
          const at = a.binding.data?.lastActiveAt ?? a.binding.data?.boundAt ?? '';
          const bt = b.binding.data?.lastActiveAt ?? b.binding.data?.boundAt ?? '';
          return bt.localeCompare(at);
        });

      const boundSessions: StrategyBoundSessionInfo[] = await Promise.all(
        rawBound.map(async ({ sessionId, binding }) => {
          const data = binding.data!;
          const stage = data.stage ?? 'strategy';
          const available = await this.deps.nativeSessionAvailable(sessionId).catch(() => false);
          return {
            sessionId,
            label: data.label || defaultSessionLabel(account.name, stage),
            boundAt: data.boundAt,
            lastActiveAt: data.lastActiveAt ?? data.boundAt,
            stage,
            available,
            pendingProposalCount: pendingBySession.get(sessionId) ?? 0,
          };
        }),
      );

      const boundSessionIds = rawBound.map(({ sessionId }) => sessionId);
      const savedTask = accountTaskStateSchema.safeParse(tasks.get(accountId));
      const defaultStage: PlanningStage =
        calendar.items.length > 0 ? 'schedule'
          : launchBook.current && launchBook.current.status !== 'archived' ? 'launch'
            : 'strategy';

      return {
        boundSessionIds,
        boundSessions,
        lastStage: savedTask.success ? savedTask.data.lastStage : defaultStage,
        lastSessionId: savedTask.success ? savedTask.data.lastSessionId : (boundSessions.find((s) => s.available)?.sessionId ?? boundSessionIds[0] ?? null),
        launchStatus: launchBook.current?.status ?? 'none',
        calendarCount: calendar.items.length,
        agentToolsEnabled: this.deps.agentToolsEnabled(),
        accountId: account.account_id,
        accountName: account.name,
        accountTrack: account.track,
        strategyRevision: strategy?.revision ?? 0,
        launchRevision: launchBook.current?.revision ?? 0,
        proposals,
      };
    });
  }

  async cancelProposal(accountId: string, proposalId: string): Promise<StrategyProposal> {
    return this.deps.serialize(async () => {
      if (this.deps.currentAccount() !== accountId) {
        throw new WewriteServiceError('account-switched', '工作账号已切换，请刷新页面后重试');
      }
      this.deps.activeAccountProfile(accountId);
      const proposal = await this.loadProposal(accountId, proposalId);
      if (proposal.status === 'applied') {
        throw new WewriteServiceError('proposal-already-applied', '已应用完成的草案不可取消');
      }
      const next: StrategyProposal = {
        ...proposal,
        status: 'cancelled',
        updatedAt: this.nowDate().toISOString(),
      };
      await (await this.table()).put(next.id, next);
      return next;
    });
  }

  private async applyProposal(input: StrategyAssistantApplyInput): Promise<StrategyProposalApplyResult> {
    return this.deps.serialize(async () => {
      if (this.deps.currentAccount() !== input.account_id) {
        throw new WewriteServiceError('account-switched', '当前工作账号已切换，已阻止将草案写入其他账号');
      }
      this.deps.activeAccountProfile(input.account_id);
      const table = await this.table();
      let proposal = await this.loadProposal(input.account_id, input.proposalId);

      if (proposal.status === 'applied') {
        throw new WewriteServiceError('proposal-already-applied', '该 AI 策划草案已经应用，请勿重复提交');
      }
      if (proposal.status === 'cancelled') {
        throw new WewriteServiceError('proposal-cancelled', '该 AI 策划草案已取消，无法应用');
      }
      this.checkExpiry(proposal);
      if (proposal.contentRevision !== input.contentRevision) {
        throw new WewriteServiceError('proposal-revision-conflict', '草案内容已更新，请刷新并重新确认最新版');
      }

      const wantStrategy = Boolean(proposal.strategy) && input.applyStrategy !== false;
      const wantLaunch = Boolean(proposal.launchPlan) && input.applyLaunchPlan !== false;
      const wantConfirmLaunch = wantLaunch && Boolean(input.confirmLaunchPlan);
      const wantCalendar = wantConfirmLaunch && Boolean(input.importCalendar);

      if (!wantStrategy && !wantLaunch) {
        throw new WewriteServiceError('proposal-empty-selection', '请至少选择一项要应用的策划内容');
      }

      const steps = { ...proposal.appliedSteps, lastError: null as string | null };
      let anyProgress = Boolean(steps.strategyRevision || steps.launchPlanRevision || steps.calendarImportedCount !== null);

      const persistProgress = async (status: StrategyProposal['status'], errMsg: string | null) => {
        proposal = strategyProposalSchema.parse({
          ...proposal,
          status,
          appliedSteps: { ...steps, lastError: errMsg?.slice(0, 500) ?? null },
          updatedAt: this.nowDate().toISOString(),
        });
        await table.put(proposal.id, proposal);
      };

      try {
        // Step 1: Strategy
        let latestStrategy = await this.deps.readStrategy(input.account_id);
        const currentRev = latestStrategy?.revision ?? 0;
        const expectedStrategyRev = steps.strategyRevision ?? proposal.expectedStrategyRevision;
        if (currentRev !== expectedStrategyRev) {
          throw new WewriteServiceError(
            'strategy-revision-conflict',
            `当前账号策略版本已从 v${expectedStrategyRev} 变更为 v${currentRev}，请基于最新策略重新生成草案。`,
          );
        }
        let latestLaunch: StoredLaunchPlan | null = wantLaunch
          ? (await this.deps.readLaunchBook(input.account_id)).current : null;
        const currentLaunchRev = latestLaunch?.revision ?? 0;
        const expectedLaunchRev = steps.launchPlanRevision ?? proposal.expectedLaunchRevision;
        if (wantLaunch && (currentLaunchRev !== expectedLaunchRev ||
          (steps.launchPlanId !== null && latestLaunch?.id !== steps.launchPlanId))) {
          throw new WewriteServiceError(
            'launch-revision-conflict',
            `起步计划已修改或归档（基准 v${expectedLaunchRev}，当前 v${currentLaunchRev}），请重新核对计划。`,
          );
        }
        let planToSave = proposal.launchPlan;
        if (wantLaunch && planToSave && steps.launchPlanRevision === null) {
          const previous = latestLaunch?.status === 'archived' ? undefined : latestLaunch?.plan.source;
          const replacement = currentTemplateReplacement(planToSave.source, previous);
          if (replacement) {
            if (input.reassociateTemplateVersion !== replacement.version) throw new WewriteServiceError(
              'proposal-template-version', `运营模板版本无效。请在确认窗口核对并重新关联「${replacement.label}」登记版本「${replacement.version}」。`);
            planToSave = { ...planToSave, source: { ...planToSave.source, version: replacement.version } };
          }
        }
        if (wantStrategy && proposal.strategy && steps.strategyRevision === null) {
          const normalized = preserveHistoricalAxesAndColumns(latestStrategy?.strategy ?? null, proposal.strategy);
          const checked = validStrategy.safeParse(normalized.strategy);
          if (!checked.success) {
            const msg = checked.error.issues.map((i) => `${i.path.join('.') || 'strategy'}: ${i.message}`).join('；');
            throw new WewriteServiceError('proposal-invalid', `策略草案未通过保存校验：${msg}`);
          }
          latestStrategy = await this.deps.saveStrategy(input.account_id, currentRev, checked.data);
          steps.strategyRevision = latestStrategy.revision;
          anyProgress = true;
          await persistProgress('partial', null);
        }

        if (wantLaunch && planToSave && steps.launchPlanRevision === null) {
          if (!latestStrategy) {
            throw new WewriteServiceError('strategy-required', '请先保存账号定位与栏目策略后再写入起步计划');
          }
          const savedBook = await this.deps.saveLaunchPlan(
            input.account_id,
            currentLaunchRev,
            latestStrategy.revision,
            planToSave,
          );
          latestLaunch = savedBook.current;
          if (latestLaunch) {
            steps.launchPlanId = latestLaunch.id;
            steps.launchPlanRevision = latestLaunch.revision;
            anyProgress = true;
            await persistProgress('partial', null);
          }
        }

        if (wantConfirmLaunch && !steps.launchConfirmed) {
          if (!latestLaunch || steps.launchPlanRevision === null) {
            throw new WewriteServiceError('launch-required', '起步计划尚未保存，无法确认');
          }
          const confirmedBook = await this.deps.confirmLaunchPlan(input.account_id, latestLaunch.revision);
          latestLaunch = confirmedBook.current;
          if (latestLaunch) {
            steps.launchPlanId = latestLaunch.id;
            steps.launchPlanRevision = latestLaunch.revision;
            steps.launchConfirmed = true;
            anyProgress = true;
            await persistProgress('partial', null);
          }
        }

        // Step 3: Editorial Calendar import
        if (wantCalendar && steps.calendarImportedCount === null) {
          if (!steps.launchPlanId || !steps.launchPlanRevision || !steps.launchConfirmed) {
            throw new WewriteServiceError('launch-confirm-required', '仅已确认的起步计划可同步导入内容排期');
          }
          const currentCal = await this.deps.readCalendar(input.account_id);
          const nextCal = await this.deps.importCalendar(
            input.account_id,
            currentCal.revision,
            steps.launchPlanId,
            steps.launchPlanRevision,
          );
          steps.calendarImportedCount = nextCal.items.filter(
            (item) => !item.detached && item.source?.planId === steps.launchPlanId && item.source?.planRevision === steps.launchPlanRevision,
          ).length;
          anyProgress = true;
        }

        await persistProgress('applied', null);
        if (proposal.sessionId) {
          const nextStage: PlanningStage =
            steps.calendarImportedCount !== null ? 'schedule'
              : steps.launchPlanRevision !== null ? 'launch'
                : 'strategy';
          await this.touchSessionActivity(input.account_id, proposal.sessionId, nextStage).catch(() => undefined);
        }
        return {
          proposal,
          appliedStrategyRevision: steps.strategyRevision,
          appliedLaunchPlanRevision: steps.launchPlanRevision,
          launchConfirmed: steps.launchConfirmed,
          calendarImportedCount: steps.calendarImportedCount,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (anyProgress) {
          await persistProgress('partial', message);
          throw new WewriteServiceError(
            'proposal-partial-failure',
            `部分步骤已写入成功，后续步骤失败：${message}（已完成步骤已记录，不会重复写入，可在修复后继续应用剩余步骤）`,
          );
        }
        throw error;
      }
    });
  }

  dispatch(method: StrategyAssistantCommand, raw: unknown) {
    switch (method) {
      case 'strategy/assistant/chat-status':
        return this.chatStatus(strategyAssistantCommands[method].parse(raw).sessionId);
      case 'strategy/assistant/session-status': {
        const { account_id, sessionId } = strategyAssistantCommands[method].parse(raw);
        return this.deps.serialize(() => this.sessionStatusLocked(account_id, sessionId, false));
      }
      case 'strategy/assistant/bind-session': {
        const { account_id, sessionId, label, stage } = strategyAssistantCommands[method].parse(raw);
        return this.deps.serialize(() => this.sessionStatusLocked(account_id, sessionId, true, { label, stage }));
      }
      case 'strategy/assistant/task-state': {
        const { account_id, stage, sessionId, label } = strategyAssistantCommands[method].parse(raw);
        return this.deps.serialize(() => this.saveTaskStateLocked(account_id, { stage, sessionId, label }));
      }
      case 'strategy/assistant/list': {
        const { account_id } = strategyAssistantCommands[method].parse(raw);
        return this.overview(account_id);
      }
      case 'strategy/assistant/apply': {
        const input = strategyAssistantCommands[method].parse(raw);
        return this.applyProposal(input);
      }
      case 'strategy/assistant/cancel': {
        const { account_id, proposalId } = strategyAssistantCommands[method].parse(raw);
        return this.cancelProposal(account_id, proposalId);
      }
    }
  }

  async close() {
    if (this.handle) await (await this.handle).close();
    if (this.sessions) await (await this.sessions).close();
  }
}
