import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currentTemplateReplacement } from '@/shared/launch-templates';
import type { LaunchPlan } from '@/shared/launch-plan';
import type { Strategy } from '@/shared/strategy';
import type {
  PlanningStage,
  StrategyAssistantOverview,
  StrategyBoundSessionInfo,
  StrategyProposal,
  StrategyProposalApplyResult,
  StrategySessionStatus,
} from '@/shared/strategy-assistant';
import { useNativePlanningChat, useNativeSessionId } from '../chat/native-planning-chat';
import { openOverlayWithStrategy, useOverlayOpen } from '../chat/overlay-bridge';
import { emitStrategySync, useStrategySync } from '../chat/strategy-sync';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import {
  buildNaturalFocusPrompt,
  buildNaturalRevisePrompt,
  buildNaturalStarterPrompt,
  buildRefreshAfterConflictPrompt,
  type PlanningFocusTarget,
} from './planning-prompts';
import { StudioButton, StudioModal } from './ui';

const STRATEGY_FIELD_LABELS: readonly [keyof Pick<Strategy, 'position' | 'readers' | 'persona' | 'value' | 'advantage' | 'tone' | 'boundaries' | 'goals'>, string][] = [
  ['position', '一句话定位'],
  ['readers', '目标读者'],
  ['persona', '账号人设'],
  ['value', '核心价值'],
  ['advantage', '差异化优势'],
  ['tone', '写作基调'],
  ['boundaries', '内容边界'],
  ['goals', '运营目标'],
];

const PROPOSAL_STATUS_LABELS: Record<StrategyProposal['status'], string> = {
  pending: '等待用户确认',
  partial: '部分已应用（可续传）',
  applied: '已应用',
  cancelled: '已取消',
};

const STAGE_LABELS: Record<PlanningStage, string> = {
  strategy: '定位与栏目',
  launch: '起号计划',
  schedule: '内容排期',
};

const defaultApplyOptions = {
  applyStrategy: true,
  applyLaunchPlan: true,
  confirmLaunchPlan: true,
  importCalendar: true,
};

type ApplyReview = {
  reassociateTemplateVersion?: string;
  proposal: StrategyProposal;
  options: typeof defaultApplyOptions;
  steps: string[];
  downstreamImpact: string | null;
};

function isActionable(proposal: StrategyProposal): boolean {
  return (proposal.status === 'pending' || proposal.status === 'partial') && Date.parse(proposal.expiresAt) > Date.now();
}

function formatTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function computeAxesDiff(current: Strategy | null, next: Strategy) {
  const prevMap = new Map((current?.axes ?? []).map((a) => [a.id, a]));
  const nextIds = new Set(next.axes.map((a) => a.id));
  const changed: Array<{ id: string; name: string; before: string; after: string }> = [];
  let unchanged = 0;
  for (const axis of next.axes) {
    const prev = prevMap.get(axis.id);
    const afterLabel = axis.active ? `启用 ${axis.percent}%` : '停用';
    if (!prev) {
      changed.push({ id: axis.id, name: axis.name, before: '（新增）', after: `${axis.name} · ${afterLabel}` });
    } else {
      const beforeLabel = prev.active ? `启用 ${prev.percent}%` : '停用';
      if (prev.name !== axis.name || prev.active !== axis.active || prev.percent !== axis.percent) {
        changed.push({
          id: axis.id,
          name: axis.name,
          before: `${prev.name} · ${beforeLabel}`,
          after: `${axis.name} · ${afterLabel}`,
        });
      } else {
        unchanged++;
      }
    }
  }
  for (const prev of current?.axes ?? []) {
    if (!nextIds.has(prev.id)) {
      changed.push({
        id: prev.id,
        name: prev.name,
        before: `${prev.name} · ${prev.active ? `启用 ${prev.percent}%` : '停用'}`,
        after: `${prev.name} · 自动保留并停用（保护历史关联）`,
      });
    }
  }
  return { changed, unchanged };
}

function computeColumnsDiff(current: Strategy | null, next: Strategy) {
  const prevMap = new Map((current?.columns ?? []).map((c) => [c.id, c]));
  const nextIds = new Set(next.columns.map((c) => c.id));
  const axisName = (s: Strategy, id: string) => s.axes.find((a) => a.id === id)?.name ?? id;
  const changed: Array<{ id: string; name: string; before: string; after: string; direction: string }> = [];
  let unchanged = 0;
  for (const col of next.columns) {
    const prev = prevMap.get(col.id);
    const afterDesc = `${col.name}（${col.active ? '启用' : '停用'} · ${axisName(next, col.axisId)}）${col.direction ? `：${col.direction}` : ''}`;
    if (!prev) {
      changed.push({ id: col.id, name: col.name, before: '（新增栏目）', after: afterDesc, direction: col.direction });
    } else if (
      prev.name !== col.name ||
      prev.active !== col.active ||
      prev.direction !== col.direction ||
      prev.axisId !== col.axisId
    ) {
      const prevAxis = current ? axisName(current, prev.axisId) : prev.axisId;
      const beforeDesc = `${prev.name}（${prev.active ? '启用' : '停用'} · ${prevAxis}）${prev.direction ? `：${prev.direction}` : ''}`;
      changed.push({ id: col.id, name: col.name, before: beforeDesc, after: afterDesc, direction: col.direction });
    } else {
      unchanged++;
    }
  }
  for (const prev of current?.columns ?? []) {
    if (!nextIds.has(prev.id)) {
      const prevAxis = current ? axisName(current, prev.axisId) : prev.axisId;
      changed.push({
        id: prev.id,
        name: prev.name,
        before: `${prev.name}（${prev.active ? '启用' : '停用'} · ${prevAxis}）`,
        after: `${prev.name}（自动保留并停用，保护历史关联）`,
        direction: prev.direction,
      });
    }
  }
  return { changed, unchanged };
}

function computeLaunchDiff(current: LaunchPlan | null | undefined, next: LaunchPlan) {
  const prevMap = new Map((current?.articles ?? []).map((a) => [a.id, a]));
  const metaChanges: string[] = [];
  if (current) {
    if (current.startDate !== next.startDate) metaChanges.push(`起始日期：${current.startDate} -> ${next.startDate}`);
    if (current.cycleDays !== next.cycleDays) metaChanges.push(`周期：${current.cycleDays}天 -> ${next.cycleDays}天`);
    if (current.weeklyFrequency !== next.weeklyFrequency) metaChanges.push(`频率：每周 ${current.weeklyFrequency} 篇 -> ${next.weeklyFrequency} 篇`);
    if (current.goal !== next.goal) metaChanges.push('起号目标已调整');
  }
  const changedArticles: Array<{ id: string; index: number; before?: string; after: string; angle: string; stage: string }> = [];
  let unchangedArticles = 0;
  next.articles.forEach((art, idx) => {
    const prev = prevMap.get(art.id);
    if (!prev) {
      changedArticles.push({ id: art.id, index: idx + 1, after: art.title, angle: art.angle, stage: art.stage });
    } else if (
      prev.title !== art.title ||
      prev.angle !== art.angle ||
      prev.columnId !== art.columnId ||
      prev.stage !== art.stage ||
      prev.objective !== art.objective
    ) {
      changedArticles.push({ id: art.id, index: idx + 1, before: prev.title, after: art.title, angle: art.angle, stage: art.stage });
    } else {
      unchangedArticles++;
    }
  });
  return { metaChanges, changedArticles, unchangedArticles };
}

export function StrategyAssistantPanel({
  rpc,
  accountId,
  accountName,
  accountTrack,
  currentStrategy,
  currentLaunchPlan,
  stage = 'strategy',
  compact = false,
  open,
  targetProposalId,
  focusRequest,
  onClose,
  onApplied,
  onPendingCountChange,
  onNavigateStage,
}: {
  rpc: WewriteRpc;
  accountId: string;
  accountName: string;
  accountTrack: string;
  currentStrategy: Strategy | null;
  currentLaunchPlan?: LaunchPlan | null;
  stage?: PlanningStage;
  compact?: boolean;
  open: boolean;
  targetProposalId?: string;
  focusRequest?: PlanningFocusTarget | null;
  onClose(): void;
  onApplied(result: StrategyProposalApplyResult): void;
  onPendingCountChange?: (count: number) => void;
  onNavigateStage?: (stage: PlanningStage) => void;
}) {
  const store = useStore();
  const route = store?.route;
  const navigate = store?.navigate;
  const studioOpen = useOverlayOpen();
  const syncEvent = useStrategySync();
  const reviewRoute = targetProposalId && route?.kind === 'strategy' ? route : undefined;
  const openNativeChat = useNativePlanningChat();
  const activeSessionId = useNativeSessionId();

  const [activeBinding, setActiveBinding] = useState<StrategySessionStatus | null>(null);
  const [overview, setOverview] = useState<StrategyAssistantOverview | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadError, setLoadError] = useState('');
  const [lastApplied, setLastApplied] = useState<StrategyProposalApplyResult | null>(null);

  const requestSequence = useRef(0);
  const fetching = useRef(false);
  const openingChat = useRef(false);
  const lastHandledFocus = useRef(0);
  const reviewHeading = useRef<HTMLHeadingElement>(null);

  const [chatBusy, setChatBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [applyOptions, setApplyOptions] = useState<Record<string, typeof defaultApplyOptions>>({});
  const [review, setReview] = useState<ApplyReview | null>(null);
  const [bindReviewSession, setBindReviewSession] = useState<string>();
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string; result?: StrategyProposalApplyResult } | null>(null);
  const applying = useRef(false);

  useEffect(() => { setBindReviewSession(undefined); }, [activeSessionId]);

  const boundSessions: StrategyBoundSessionInfo[] = useMemo(() => {
    if (overview?.boundSessions && overview.boundSessions.length > 0) return overview.boundSessions;
    return (overview?.boundSessionIds ?? []).map((id) => ({
      sessionId: id,
      label: `${accountName} · 账号策划`,
      boundAt: '',
      lastActiveAt: '',
      stage: 'strategy' as PlanningStage,
      available: true,
      pendingProposalCount: 0,
    }));
  }, [overview?.boundSessions, overview?.boundSessionIds, accountName]);

  const preferredBoundSession = useMemo(() => {
    if (selectedSessionId && boundSessions.some((s) => s.sessionId === selectedSessionId)) return selectedSessionId;
    if (activeSessionId && boundSessions.some((s) => s.sessionId === activeSessionId)) return activeSessionId;
    if (overview?.lastSessionId && boundSessions.some((s) => s.sessionId === overview.lastSessionId)) return overview.lastSessionId;
    return boundSessions.find((s) => s.available)?.sessionId ?? boundSessions[0]?.sessionId;
  }, [selectedSessionId, activeSessionId, overview?.lastSessionId, boundSessions]);

  const currentBoundMeta = useMemo(
    () => boundSessions.find((s) => s.sessionId === preferredBoundSession),
    [boundSessions, preferredBoundSession],
  );

  const refresh = useCallback(async () => {
    const seq = ++requestSequence.current;
    fetching.current = true;
    setLoading(true);
    try {
      const [data, binding] = await Promise.all([
        rpc.call<StrategyAssistantOverview>('strategy/assistant/list', { account_id: accountId }),
        activeSessionId
          ? rpc.call<StrategySessionStatus>('strategy/assistant/session-status', {
              account_id: accountId,
              sessionId: activeSessionId,
            }).catch(() => null)
          : null,
      ]);
      if (seq !== requestSequence.current) return;
      if (data?.accountId !== accountId || !Array.isArray(data.proposals) || data.proposals.some((p) => p.account_id !== accountId)) {
        setOverview(null);
        setActiveBinding(null);
        onPendingCountChange?.(0);
        throw new Error('工作账号发生变化，请重新读取当前账号的草案。');
      }
      setOverview(data);
      setActiveBinding(binding);
      setLoadError('');
      onPendingCountChange?.(data.proposals.filter(isActionable).length);
    } catch (err) {
      if (seq === requestSequence.current) setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSequence.current) {
        setLoading(false);
        fetching.current = false;
      }
    }
  }, [rpc, accountId, activeSessionId, onPendingCountChange]);

  useEffect(() => {
    void refresh();
    const onFocus = () => { if (!document.hidden) void refresh(); };
    const tick = window.setInterval(() => {
      if (!document.hidden && !fetching.current) void refresh();
    }, 5000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      requestSequence.current++;
      window.clearInterval(tick);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [open, studioOpen, targetProposalId, reviewRoute, syncEvent.version, refresh]);

  useEffect(() => {
    if (open && targetProposalId) reviewHeading.current?.focus();
  }, [open, targetProposalId, reviewRoute]);

  const bindSession = useCallback(
    async (selectedId: string, customStage?: PlanningStage, customLabel?: string) => {
      const binding = await rpc.call<StrategySessionStatus>('strategy/assistant/bind-session', {
        account_id: accountId,
        sessionId: selectedId,
        ...(customStage ? { stage: customStage } : {}),
        ...(customLabel ? { label: customLabel } : {}),
      });
      if (binding.status !== 'bound' || !binding.agentToolsEnabled || binding.sessionId !== selectedId) {
        throw new Error('当前账号无法使用这个原生会话，请核对工具权限和账号绑定。');
      }
      setSelectedSessionId(selectedId);
      emitStrategySync({ phase: 'idle', accountId, sessionId: selectedId });
    },
    [rpc, accountId],
  );

  async function confirmBindCurrentSession() {
    if (!activeSessionId || bindReviewSession !== activeSessionId ||
      activeBinding?.sessionId !== activeSessionId || activeBinding.status !== 'unbound' ||
      !overview?.agentToolsEnabled || openingChat.current) return;
    openingChat.current = true;
    setChatBusy(true);
    setError('');
    try {
      await bindSession(activeSessionId, stage, `${accountName} · ${STAGE_LABELS[stage]}`);
      setBindReviewSession(undefined);
      setNotice(`已将当前原生对话绑定到「${accountName}」，可以直接继续讨论。`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      openingChat.current = false;
      setChatBusy(false);
    }
  }

  const jumpToHarnessChat = useCallback(
    async (options?: {
      proposal?: StrategyProposal;
      startNew?: boolean;
      customPrompt?: string;
      stageOverride?: PlanningStage;
      replaceDraft?: boolean;
      sessionIdOverride?: string;
    }) => {
      if (!overview?.agentToolsEnabled || openingChat.current) return;
      openingChat.current = true;
      setChatBusy(true);
      setError('');
      const targetStage = options?.stageOverride ?? stage;
      try {
        const chosenSession = options?.startNew
          ? undefined
          : options?.sessionIdOverride ?? options?.proposal?.sessionId ?? preferredBoundSession;
        const prompt = options?.customPrompt !== undefined
          ? options.customPrompt
          : options?.proposal
            ? buildNaturalRevisePrompt(accountName, options.proposal.summary)
            : chosenSession
              ? ''
              : buildNaturalStarterPrompt(accountName, accountTrack, Boolean(currentStrategy), targetStage);
        await openNativeChat({
          sessionId: chosenSession,
          prompt,
          ...(options?.replaceDraft ? { whenDraftExists: 'replace' as const } : {}),
          accountId,
          stage: targetStage,
          ...(options?.proposal ? { proposalId: options.proposal.id } : {}),
          openSidebar: !compact,
          bind: (sid) => bindSession(sid, targetStage, `${accountName} · ${STAGE_LABELS[targetStage]}`),
        });
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        openingChat.current = false;
        setChatBusy(false);
      }
    },
    [overview?.agentToolsEnabled, stage, preferredBoundSession, accountName, accountTrack, currentStrategy, openNativeChat, accountId, compact, bindSession, refresh],
  );

  // Respond to external object-level "AI 修改" requests from StrategyPage / LaunchPlanPage / EditorialCalendar
  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === lastHandledFocus.current || !overview?.agentToolsEnabled) return;
    lastHandledFocus.current = focusRequest.nonce;
    const prompt = buildNaturalFocusPrompt(accountName, focusRequest);
    void jumpToHarnessChat({
      customPrompt: prompt,
      stageOverride: focusRequest.stage,
      sessionIdOverride: focusRequest.sessionId,
      replaceDraft: true,
    });
  }, [focusRequest, overview?.agentToolsEnabled, accountName, jumpToHarnessChat]);

  function handleSelectSession(nextId: string) {
    setSelectedSessionId(nextId);
    void rpc.call('strategy/assistant/task-state', {
      account_id: accountId,
      sessionId: nextId,
      stage,
    }).catch(() => undefined);
  }

  function computeDownstreamImpact(proposal: StrategyProposal, opts: typeof defaultApplyOptions): string | null {
    const impacts: string[] = [];
    if (proposal.strategy && opts.applyStrategy) {
      if (overview && overview.launchRevision > 0 && !(proposal.launchPlan && opts.applyLaunchPlan)) {
        const disabledCols = proposal.strategy.columns.filter((c) => !c.active).map((c) => c.name);
        impacts.push(
          `应用新定位后，已有起号计划（v${overview.launchRevision}）将进入「按最新策略校对」提示状态${disabledCols.length ? `（停用栏目：${disabledCols.join('、')}）` : ''}，不会静默覆盖现有计划或排期。`,
        );
      }
    }
    if (proposal.launchPlan && opts.applyLaunchPlan && opts.confirmLaunchPlan && opts.importCalendar && overview && (overview.calendarCount ?? 0) > 0) {
      impacts.push(`当前账号已有 ${overview.calendarCount} 条排期，导入时会按起号计划同步更新关联排期条目。`);
    }
    return impacts.length ? impacts.join(' ') : null;
  }

  function reviewProposal(proposal: StrategyProposal) {
    if (busyId) return;
    const applyOpts = applyOptions[proposal.id] ?? defaultApplyOptions;
    const actions = [
      proposal.strategy && applyOpts.applyStrategy && '保存正式账号定位与栏目策略',
      proposal.launchPlan && applyOpts.applyLaunchPlan && '写入正式起号计划',
      proposal.launchPlan && applyOpts.applyLaunchPlan && applyOpts.confirmLaunchPlan && '确认起号计划生效',
      proposal.launchPlan && applyOpts.applyLaunchPlan && applyOpts.confirmLaunchPlan && applyOpts.importCalendar && '同步导入内容排期',
    ].filter((step): step is string => typeof step === 'string');
    setOutcome(null);
    setReview({
      proposal,
      options: applyOpts,
      steps: actions,
      downstreamImpact: computeDownstreamImpact(proposal, applyOpts),
    });
  }

  const templateReplacement = review?.options.applyLaunchPlan && !review.proposal.appliedSteps?.launchPlanRevision
    ? currentTemplateReplacement(review.proposal.launchPlan?.source) : null;

  async function applyProposal() {
    if (!review || outcome || applying.current) return;
    const { proposal, options: applyOpts } = review;
    applying.current = true;
    setBusyId(proposal.id);
    setError('');
    setNotice('');
    try {
      const result = await rpc.call<StrategyProposalApplyResult>('strategy/assistant/apply', {
        account_id: accountId,
        proposalId: proposal.id,
        confirm: true,
        contentRevision: proposal.contentRevision,
        ...(review.reassociateTemplateVersion && { reassociateTemplateVersion: review.reassociateTemplateVersion }),
        applyStrategy: Boolean(proposal.strategy) && applyOpts.applyStrategy,
        applyLaunchPlan: Boolean(proposal.launchPlan) && applyOpts.applyLaunchPlan,
        confirmLaunchPlan: Boolean(proposal.launchPlan) && applyOpts.applyLaunchPlan && applyOpts.confirmLaunchPlan,
        importCalendar:
          Boolean(proposal.launchPlan) &&
          applyOpts.applyLaunchPlan &&
          applyOpts.confirmLaunchPlan &&
          applyOpts.importCalendar,
      });
      const summaryParts: string[] = [];
      if (result.appliedStrategyRevision) summaryParts.push(`账号策略已更新至 v${result.appliedStrategyRevision}`);
      if (result.appliedLaunchPlanRevision) {
        summaryParts.push(`起步计划已写入 v${result.appliedLaunchPlanRevision}${result.launchConfirmed ? '（已确认）' : '（草稿）'}`);
      }
      if (result.calendarImportedCount !== null) {
        summaryParts.push(`已导入 ${result.calendarImportedCount} 条内容排期`);
      }
      const message = `已应用到「${accountName}」，${summaryParts.join('，')}。`;
      setNotice(message);
      setLastApplied(result);
      setOutcome({ ok: true, message, result });
      emitStrategySync({ phase: 'applied', accountId, proposalId: proposal.id });
      onApplied(result);
      await refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      setOutcome({ ok: false, message });
      emitStrategySync({ phase: 'failed', accountId, proposalId: proposal.id, message });
      await refresh();
    } finally {
      applying.current = false;
      setBusyId(null);
    }
  }

  async function cancelProposal(proposal: StrategyProposal) {
    if (busyId) return;
    setBusyId(proposal.id);
    setError('');
    setNotice('');
    try {
      await rpc.call('strategy/assistant/cancel', {
        account_id: accountId,
        proposalId: proposal.id,
      });
      setNotice('已取消该 AI 策划草案。');
      emitStrategySync({ phase: 'idle', accountId, proposalId: proposal.id });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  function goToStage(nextStage: PlanningStage) {
    if (onNavigateStage) {
      onNavigateStage(nextStage);
      return;
    }
    if (compact) {
      openOverlayWithStrategy({ accountId, stage: nextStage });
      return;
    }
    navigate?.({ kind: nextStage });
  }

  if (!open) return null;

  const accountProposals = overview?.proposals ?? [];
  const proposals = targetProposalId ? accountProposals.filter((p) => p.id === targetProposalId) : accountProposals;
  const actionable = proposals.filter(isActionable);
  const history = proposals.filter((p) => !isActionable(p)).slice(0, 5);
  const canChat = Boolean(overview?.agentToolsEnabled) && !chatBusy && !loadError;

  const currentErrorText = error || loadError;
  const isVersionConflict = /版本|冲突|重新核对|已更新/.test(currentErrorText);
  const isSessionUnavailableError = /归档|不可用|重新打开/.test(currentErrorText) || (currentBoundMeta !== undefined && !currentBoundMeta.available);

  const liveStatusBadge = (() => {
    if (syncEvent.phase === 'executing') return { label: '正在执行策划工具…', tone: 'running' as const };
    if (isVersionConflict) return { label: '需要重新核对版本', tone: 'warn' as const };
    if (actionable.length > 0) return { label: `等待用户确认（${actionable.length}）`, tone: 'pending' as const };
    if (lastApplied || (syncEvent.phase === 'applied' && syncEvent.accountId === accountId))
      return { label: '已应用到正式数据', tone: 'ok' as const };
    if (overview?.agentToolsEnabled) return { label: '协同就绪', tone: 'ok' as const };
    return { label: 'Agent 工具未开启', tone: 'warn' as const };
  })();

  const bindingLabel = activeBinding?.sessionId === activeSessionId && activeBinding
    ? { bound: '已绑定当前账号', unbound: '尚未绑定', 'other-account': '已绑定其他账号', unavailable: '不可用' }[activeBinding.status]
    : '待核对';

  return (
    <section
      className={compact ? 'st-ai-panel st-ai-panel--compact' : 'st-ai-panel'}
      aria-label="AI 策划助手协同面板"
      data-testid="st-ai-panel"
    >
      <header className="st-ai-head">
        <div>
          <div className="st-ai-title-row">
            <h2>AI 策划协同</h2>
            <span className="st-status">工作账号：{accountName}</span>
            <span className="st-status" data-tone={liveStatusBadge.tone} data-ok={overview?.agentToolsEnabled ? 'true' : 'false'}>
              {liveStatusBadge.label}
            </span>
          </div>
          <p className="st-ai-sub">
            用自然语言沟通定位、栏目、起号计划或局部修改；正式数据仅在你确认后写入，不会自动发文。
          </p>
        </div>
        <div className="st-actions">
          <StudioButton disabled={loading} onClick={() => void refresh()}>
            <Icon name="refresh-cw" size={12} />
            刷新
          </StudioButton>
          {compact ? (
            <StudioButton onClick={() => openOverlayWithStrategy({ accountId, stage })}>
              完整工作台
            </StudioButton>
          ) : (
            <StudioButton onClick={onClose}>{targetProposalId ? '查看全部草案' : '收起面板'}</StudioButton>
          )}
        </div>
      </header>

      {overview && !overview.agentToolsEnabled && (
        <div className="st-ai-warn" role="alert">
          <div>
            <strong>当前尚未开启 Agent 工具总开关</strong>
            <p>开启后，原生对话中的 AI 助手即可读取「{accountName}」并提交结构化策划草案。</p>
          </div>
          <StudioButton
            primary
            onClick={() => {
              if (compact) openOverlayWithStrategy({ accountId });
              navigate?.({ kind: 'settings', section: 'agent' });
            }}
          >
            前往开启 Agent 工具
          </StudioButton>
        </div>
      )}

      <div className="st-ai-launch">
        <div className="st-ai-launch-copy">
          <div className="st-ai-title-row">
            <strong>
              {!overview
                ? '正在读取策划任务状态…'
                : currentBoundMeta
                  ? `当前策划任务：${currentBoundMeta.label}`
                  : '尚未建立本账号的 AI 策划任务'}
            </strong>
            {currentBoundMeta && !currentBoundMeta.available && (
              <span className="st-status" data-ok="false">原会话已归档或不可用</span>
            )}
          </div>
          {boundSessions.length > 1 && (
            <label className="st-ai-session-picker">
              <span>切换已有策划任务（{boundSessions.length}）：</span>
              <select
                aria-label="选择要继续的策划任务"
                value={preferredBoundSession ?? ''}
                onChange={(e) => handleSelectSession(e.target.value)}
              >
                {boundSessions.map((item) => (
                  <option key={item.sessionId} value={item.sessionId}>
                    {item.label} · {STAGE_LABELS[item.stage]}
                    {item.lastActiveAt ? ` · ${formatTime(item.lastActiveAt)}` : ''}
                    {item.pendingProposalCount > 0 ? `（待确认 ${item.pendingProposalCount}）` : ''}
                    {!item.available ? '（已归档）' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="st-ai-sub">
            {activeBinding?.sessionId === activeSessionId && activeBinding?.status === 'other-account'
              ? `当前打开的原生对话已绑定其他账号${activeBinding.otherAccountName ? `「${activeBinding.otherAccountName}」` : ''}，为防跨账号误写，请切回原账号或为「${accountName}」新建策划会话。`
              : activeBinding?.sessionId === activeSessionId && activeBinding?.status === 'unbound'
                ? `当前原生对话尚未绑定到「${accountName}」；如需在当前对话直接策划，请先点击「绑定当前对话」。`
                : `待确认草案 ${accountProposals.filter(isActionable).length} 份 · 当前阶段：${STAGE_LABELS[stage]}`}
          </p>
        </div>

        <div className="st-actions">
          <StudioButton
            primary
            disabled={!canChat}
            onClick={() => void jumpToHarnessChat({ startNew: currentBoundMeta ? !currentBoundMeta.available : false })}
          >
            <Icon name="message-circle" size={12} />
            {chatBusy
              ? '正在打开原生对话…'
              : currentBoundMeta && currentBoundMeta.available
                ? '继续 AI 策划'
                : '开始 AI 策划'}
          </StudioButton>
          {currentBoundMeta && (
            <StudioButton disabled={!canChat} onClick={() => void jumpToHarnessChat({ startNew: true })}>
              新建策划会话
            </StudioButton>
          )}
          {activeBinding?.sessionId === activeSessionId && activeBinding?.status === 'unbound' && (
            <StudioButton disabled={!canChat} onClick={() => setBindReviewSession(activeSessionId)}>
              绑定当前对话
            </StudioButton>
          )}
        </div>

        <details className="st-ai-diag">
          <summary>诊断详情（会话与账号绑定信息）</summary>
          <div className="st-ai-diag-body">
            <span>工作账号 ID：{accountId}</span>
            <span>当前原生会话：{activeSessionId ? `${activeSessionId}（${bindingLabel}）` : '未选中'}</span>
            {preferredBoundSession && <span>关联策划会话：{preferredBoundSession}</span>}
            {activeBinding?.otherAccountName && <span>会话绑定账号：{activeBinding.otherAccountName}</span>}
          </div>
        </details>
      </div>

      {isSessionUnavailableError && currentBoundMeta && !currentBoundMeta.available && (
        <div className="st-ai-warn" role="status">
          <div>
            <strong>上次策划会话已归档或不可用</strong>
            <p>系统不会静默切换到其他账号或无关会话，你可以为「{accountName}」新建延续策划会话继续工作。</p>
          </div>
          <StudioButton primary disabled={!canChat} onClick={() => void jumpToHarnessChat({ startNew: true })}>
            新建延续策划会话
          </StudioButton>
        </div>
      )}

      {currentErrorText && (
        <div className="st-ai-error" role="alert">
          <div>{currentErrorText}</div>
          <div className="st-actions" style={{ marginTop: 6 }}>
            <StudioButton onClick={() => void refresh()}>刷新最新状态</StudioButton>
            {isVersionConflict && canChat && (
              <StudioButton
                primary
                onClick={() => void jumpToHarnessChat({
                  customPrompt: buildRefreshAfterConflictPrompt(accountName),
                  replaceDraft: true,
                })}
              >
                回到对话按最新数据更新草案
              </StudioButton>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div className="st-ai-notice" role="status">
          <div>{notice}</div>
          {lastApplied?.appliedStrategyRevision && !lastApplied.appliedLaunchPlanRevision && (
            <div className="st-actions" style={{ marginTop: 8 }}>
              <StudioButton primary onClick={() => void jumpToHarnessChat({
                stageOverride: 'launch',
                customPrompt: buildNaturalStarterPrompt(accountName, accountTrack, true, 'launch'),
                replaceDraft: true,
              })}>
                <Icon name="sparkles" size={12} />
                下一步：用 AI 生成起号计划
              </StudioButton>
              <StudioButton onClick={() => goToStage('launch')}>进入起号计划页</StudioButton>
            </div>
          )}
          {lastApplied?.calendarImportedCount !== null && lastApplied?.calendarImportedCount !== undefined && (
            <div className="st-actions" style={{ marginTop: 8 }}>
              <StudioButton primary onClick={() => goToStage('schedule')}>前往查看内容排期</StudioButton>
            </div>
          )}
        </div>
      )}

      <div className="st-ai-section">
        <h3 ref={reviewHeading} tabIndex={targetProposalId ? -1 : undefined}>
          {targetProposalId ? '当前审阅的策划草案' : `待确认 AI 策划草案（${actionable.length}）`}
        </h3>
        {actionable.length === 0 ? (
          <p className="st-ai-empty">
            {!overview
              ? '正在读取草案…'
              : targetProposalId
                ? (history.length ? '这份草案已处理完成，可在下方查看处理记录。' : '当前账号下未找到该草案。')
                : '暂无待确认草案。点击「开始 AI 策划」或在原生对话中提出修改要求，生成的草案会自动同步到这里。'}
          </p>
        ) : (
          actionable.map((proposal) => {
            const applyOpts = applyOptions[proposal.id] ?? defaultApplyOptions;
            const setApplyOpts = (next: typeof defaultApplyOptions) =>
              setApplyOptions((all) => ({ ...all, [proposal.id]: next }));
            const expanded = targetProposalId === proposal.id || expandedId === proposal.id;

            const changedStrategyFields = proposal.strategy
              ? STRATEGY_FIELD_LABELS.filter(([key]) => (currentStrategy?.[key] ?? '') !== proposal.strategy![key])
              : [];
            const unchangedStrategyCount = proposal.strategy
              ? STRATEGY_FIELD_LABELS.length - changedStrategyFields.length
              : 0;
            const axesDiff = proposal.strategy ? computeAxesDiff(currentStrategy, proposal.strategy) : null;
            const colsDiff = proposal.strategy ? computeColumnsDiff(currentStrategy, proposal.strategy) : null;
            const launchDiff = proposal.launchPlan ? computeLaunchDiff(currentLaunchPlan, proposal.launchPlan) : null;
            const downstreamHint = computeDownstreamImpact(proposal, applyOpts);

            return (
              <article key={proposal.id} className="st-ai-proposal" data-testid="st-ai-proposal">
                <div className="st-ai-proposal-head">
                  <div>
                    <div className="st-ai-title-row">
                      <strong>{proposal.summary}</strong>
                      <span className="st-status" data-tone="pending">{PROPOSAL_STATUS_LABELS[proposal.status]}</span>
                      <span className="st-tag">草案 v{proposal.contentRevision}</span>
                      {proposal.strategy && <span className="st-tag">定位与栏目</span>}
                      {proposal.launchPlan && (
                        <span className="st-tag">
                          起号计划 · {proposal.launchPlan.cycleDays} 天 / {proposal.launchPlan.articles.length} 篇
                        </span>
                      )}
                      {proposal.schedulePreview.length > 0 && (
                        <span className="st-tag">{proposal.schedulePreview.length} 条排期预览</span>
                      )}
                    </div>
                    {proposal.changeReason && (
                      <p className="st-ai-reason">修改说明：{proposal.changeReason}</p>
                    )}
                    {proposal.changedFields && proposal.changedFields.length > 0 && (
                      <div className="st-ai-axes-bar" style={{ marginTop: 6 }}>
                        <span className="st-status" data-tone="ok">本次局部修改（其余未提及项已保护）</span>
                        {proposal.changedFields.map((item) => (
                          <span key={item} className="st-tag">{item}</span>
                        ))}
                      </div>
                    )}
                    <small className="st-ai-meta">
                      更新于 {formatTime(proposal.updatedAt)} · 有效期至 {formatTime(proposal.expiresAt)} · 仅写入账号「{proposal.accountName}」
                    </small>
                  </div>
                </div>

                {proposal.status === 'partial' && (
                  <div className="st-ai-warn" role="status">
                    <div>
                      <strong>上次应用仅完成了部分步骤（可安全续传，已完成项不会重复写入）：</strong>
                      <p>
                        策略：{proposal.appliedSteps.strategyRevision ? `已写入 v${proposal.appliedSteps.strategyRevision}` : '待写入'} ·
                        起步计划：{proposal.appliedSteps.launchPlanRevision ? `已写入 v${proposal.appliedSteps.launchPlanRevision}${proposal.appliedSteps.launchConfirmed ? '（已确认）' : ''}` : '待写入'} ·
                        排期导入：{proposal.appliedSteps.calendarImportedCount !== null ? `已导入 ${proposal.appliedSteps.calendarImportedCount} 条` : '待导入'}
                      </p>
                      {proposal.appliedSteps.lastError && <p>上次中断原因：{proposal.appliedSteps.lastError}</p>}
                    </div>
                  </div>
                )}

                {proposal.strategy && (
                  <div className="st-ai-diff">
                    <div className="st-ai-diff-summary">
                      <strong>
                        变更对比：
                        {changedStrategyFields.length > 0 ? `${changedStrategyFields.length} 项定位字段变动` : '定位字段未变'}
                        {axesDiff ? ` · ${axesDiff.changed.length} 条主轴变动` : ''}
                        {colsDiff ? ` · ${colsDiff.changed.length} 个栏目变动` : ''}
                      </strong>
                      <small>
                        未变项已自动保护（{unchangedStrategyCount} 项定位 / {axesDiff?.unchanged ?? 0} 条主轴 / {colsDiff?.unchanged ?? 0} 个栏目未变）
                      </small>
                    </div>

                    {changedStrategyFields.length > 0 && (
                      <dl className="st-ai-diff-grid">
                        {changedStrategyFields.slice(0, expanded ? 8 : 4).map(([key, label]) => (
                          <div key={key} className="st-ai-diff-row">
                            <dt>{label}</dt>
                            <dd>
                              {currentStrategy?.[key] && <span className="st-ai-before">修改前：{currentStrategy[key]}</span>}
                              <span className="st-ai-after">修改后：{proposal.strategy![key] || '（空）'}</span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {axesDiff && axesDiff.changed.length > 0 && (
                      <div className="st-ai-diff-block">
                        <strong>主轴比例变化</strong>
                        <ul className="st-ai-diff-list">
                          {axesDiff.changed.map((row) => (
                            <li key={row.id}>
                              <span>
                                <em className="st-ai-before">{row.before}</em> → <b className="st-ai-after">{row.after}</b>
                              </span>
                              {proposal.status === 'pending' && canChat && (
                                <button
                                  type="button"
                                  className="st-ai-mini-btn"
                                  onClick={() => void jumpToHarnessChat({
                                    proposal,
                                    customPrompt: buildNaturalFocusPrompt(accountName, {
                                      kind: 'axis',
                                      id: row.id,
                                      name: row.name,
                                      detail: row.after,
                                      stage: 'strategy',
                                      nonce: Date.now(),
                                    }),
                                    replaceDraft: true,
                                  })}
                                >
                                  AI 调整
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {colsDiff && colsDiff.changed.length > 0 && (
                      <div className="st-ai-diff-block">
                        <strong>栏目变化</strong>
                        <ul className="st-ai-diff-list">
                          {colsDiff.changed.map((row) => (
                            <li key={row.id}>
                              <div>
                                <div className="st-ai-before">原：{row.before}</div>
                                <div className="st-ai-after">新：{row.after}</div>
                              </div>
                              {proposal.status === 'pending' && canChat && (
                                <button
                                  type="button"
                                  className="st-ai-mini-btn"
                                  onClick={() => void jumpToHarnessChat({
                                    proposal,
                                    customPrompt: buildNaturalFocusPrompt(accountName, {
                                      kind: 'column',
                                      id: row.id,
                                      name: row.name,
                                      detail: row.direction,
                                      stage: 'strategy',
                                      nonce: Date.now(),
                                    }),
                                    replaceDraft: true,
                                  })}
                                >
                                  AI 修改
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="st-ai-axes-bar">
                      {proposal.strategy.axes
                        .filter((a) => a.active)
                        .map((axis) => (
                          <span key={axis.id} className="st-tag">
                            {axis.name} {axis.percent}%
                          </span>
                        ))}
                    </div>

                    {expanded && (
                      <details className="st-ai-unchanged" open>
                        <summary>展开查看完整主轴、栏目与全部定位字段</summary>
                        <ul>
                          {proposal.strategy.columns.map((column) => (
                            <li key={`column-${column.id}`}>
                              {column.name} · {column.active ? '启用' : '停用'} · {proposal.strategy!.axes.find((axis) => axis.id === column.axisId)?.name} · {column.direction}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}

                {proposal.launchPlan && (
                  <div className="st-ai-detail-box">
                    <div className="st-ai-diff-summary">
                      <strong>
                        起号计划与排期草案：{proposal.launchPlan.cycleDays} 天 · 每周 {proposal.launchPlan.weeklyFrequency} 篇 · 起始 {proposal.launchPlan.startDate}
                      </strong>
                      {launchDiff && currentLaunchPlan && (
                        <small>
                          {launchDiff.changedArticles.length} 篇有变动，其余 {launchDiff.unchangedArticles} 篇未变
                          {launchDiff.metaChanges.length ? ` · ${launchDiff.metaChanges.join('、')}` : ''}
                        </small>
                      )}
                    </div>
                    {launchDiff && launchDiff.changedArticles.length > 0 && currentLaunchPlan && (
                      <ul className="st-ai-diff-list">
                        {launchDiff.changedArticles.map((art) => (
                          <li key={art.id}>
                            <div>
                              <span>第 {art.index} 篇</span>
                              {art.before && <div className="st-ai-before">原：{art.before}</div>}
                              <div className="st-ai-after">新：{art.after}</div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                    <table className="st-ai-table">
                      <thead>
                        <tr>
                          <th>建议日期</th>
                          <th>阶段</th>
                          <th>篇目标题</th>
                          {proposal.status === 'pending' && canChat && <th>局部调整</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {proposal.schedulePreview.slice(0, expanded ? 180 : 6).map((row) => (
                          <tr key={row.articleId}>
                            <td>{row.date} {row.time}</td>
                            <td>{row.stage || '—'}</td>
                            <td>{row.title}</td>
                            {proposal.status === 'pending' && canChat && (
                              <td>
                                <button
                                  type="button"
                                  className="st-ai-mini-btn"
                                  onClick={() => void jumpToHarnessChat({
                                    proposal,
                                    stageOverride: 'launch',
                                    customPrompt: buildNaturalFocusPrompt(accountName, {
                                      kind: 'article',
                                      id: row.articleId,
                                      name: row.title,
                                      detail: `建议排期 ${row.date}`,
                                      stage: 'launch',
                                      nonce: Date.now(),
                                    }),
                                    replaceDraft: true,
                                  })}
                                >
                                  AI 修改
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {downstreamHint && (
                  <div className="st-ai-impact" role="note">
                    <strong>下游依赖提示：</strong>{downstreamHint}
                  </div>
                )}

                <div className="st-ai-apply-checks">
                  {proposal.strategy && (
                    <label>
                      <input
                        type="checkbox"
                        checked={applyOpts.applyStrategy}
                        onChange={(e) => setApplyOpts({ ...applyOpts, applyStrategy: e.target.checked })}
                      />
                      <span>应用账号定位与栏目策略</span>
                    </label>
                  )}
                  {proposal.launchPlan && (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={applyOpts.applyLaunchPlan}
                          onChange={(e) => setApplyOpts({ ...applyOpts, applyLaunchPlan: e.target.checked })}
                        />
                        <span>写入起步计划</span>
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          disabled={!applyOpts.applyLaunchPlan}
                          checked={applyOpts.applyLaunchPlan && applyOpts.confirmLaunchPlan}
                          onChange={(e) => setApplyOpts({ ...applyOpts, confirmLaunchPlan: e.target.checked })}
                        />
                        <span>同步确认起步计划</span>
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          disabled={!applyOpts.applyLaunchPlan || !applyOpts.confirmLaunchPlan}
                          checked={applyOpts.applyLaunchPlan && applyOpts.confirmLaunchPlan && applyOpts.importCalendar}
                          onChange={(e) => setApplyOpts({ ...applyOpts, importCalendar: e.target.checked })}
                        />
                        <span>同步导入内容排期</span>
                      </label>
                    </>
                  )}
                </div>

                <div className="st-actions">
                  {proposal.status === 'pending' && (
                    <StudioButton disabled={!canChat || Boolean(busyId)} onClick={() => void jumpToHarnessChat({ proposal, replaceDraft: true })}>
                      继续对话修改
                    </StudioButton>
                  )}
                  {!targetProposalId && (
                    <StudioButton onClick={() => setExpandedId(expanded ? null : proposal.id)}>
                      {expanded ? '收起完整方案' : '查看完整方案'}
                    </StudioButton>
                  )}
                  <StudioButton disabled={Boolean(busyId || loadError)} onClick={() => void cancelProposal(proposal)}>
                    取消草案
                  </StudioButton>
                  <StudioButton
                    primary
                    disabled={Boolean(busyId || loadError) || !(proposal.strategy && applyOpts.applyStrategy || proposal.launchPlan && applyOpts.applyLaunchPlan)}
                    onClick={() => reviewProposal(proposal)}
                  >
                    <Icon name="check" size={12} />
                    {busyId === proposal.id ? '正在应用…' : '应用到当前账号'}
                  </StudioButton>
                </div>
              </article>
            );
          })
        )}
      </div>

      {bindReviewSession && bindReviewSession === activeSessionId && (
        <StudioModal
          open
          title="确认绑定当前对话"
          closeLabel="关闭"
          onClose={() => { if (!openingChat.current) setBindReviewSession(undefined); }}
          footer={
            <>
              <StudioButton disabled={chatBusy} onClick={() => setBindReviewSession(undefined)}>取消</StudioButton>
              <StudioButton primary disabled={chatBusy} onClick={() => void confirmBindCurrentSession()}>
                {chatBusy ? '绑定中…' : '确认绑定'}
              </StudioButton>
            </>
          }
        >
          <p>将当前原生对话绑定到工作账号 <strong>「{accountName}」</strong>？</p>
          <p>绑定后，该对话内的 AI 策划工具仅可读取和提交该账号的待确认草案，不能访问其他账号，且不会自动覆盖正式数据。</p>
          <details className="st-ai-diag">
            <summary>诊断详情</summary>
            <p>会话标识：{activeSessionId}</p>
          </details>
        </StudioModal>
      )}

      {review && (
        <StudioModal
          open
          title="确认应用策划草案"
          closeLabel="关闭"
          onClose={() => { if (!applying.current) setReview(null); }}
          footer={
            outcome ? (
              <>
                {outcome.ok && outcome.result?.appliedStrategyRevision && !outcome.result.appliedLaunchPlanRevision && (
                  <StudioButton
                    onClick={() => {
                      setReview(null);
                      goToStage('launch');
                    }}
                  >
                    进入起号计划
                  </StudioButton>
                )}
                {outcome.ok && outcome.result?.calendarImportedCount !== null && outcome.result?.calendarImportedCount !== undefined && (
                  <StudioButton
                    onClick={() => {
                      setReview(null);
                      goToStage('schedule');
                    }}
                  >
                    查看内容排期
                  </StudioButton>
                )}
                <StudioButton primary onClick={() => setReview(null)}>返回工作台</StudioButton>
              </>
            ) : (
              <>
                <StudioButton disabled={Boolean(busyId)} onClick={() => setReview(null)}>返回核对</StudioButton>
                <StudioButton primary disabled={Boolean(busyId)} onClick={() => void applyProposal()}>
                  {busyId ? '正在应用…' : '确认应用'}
                </StudioButton>
              </>
            )
          }
        >
          <p>写入目标账号：<strong>{accountName}</strong></p>
          <p>草案 v{review.proposal.contentRevision} · {review.proposal.summary}</p>
          <p>已选写入步骤：{review.steps.join('、')}</p>
          {templateReplacement && !outcome && (
            <label><input type="checkbox" disabled={Boolean(busyId)} checked={Boolean(review.reassociateTemplateVersion)}
              onChange={e => setReview({ ...review, reassociateTemplateVersion: e.target.checked ? templateReplacement.version : undefined })} />
              原草案标记版本「{review.proposal.launchPlan?.source.version}」。如果原版本无法核实，允许将本次计划关联到「{templateReplacement.label}」登记版本「{templateReplacement.version}」。沿用原草案的篇目、栏目和日期。
            </label>
          )}
          {review.downstreamImpact && (
            <p className="st-ai-impact"><strong>影响提醒：</strong>{review.downstreamImpact}</p>
          )}
          <p className="st-ai-sub">安全说明：仅写入所选的正式策划数据，不会自动启动文章生产或对外发布。</p>
          {outcome && <p role={outcome.ok ? 'status' : 'alert'}>{outcome.message}</p>}
        </StudioModal>
      )}

      {history.length > 0 && (
        <details className="st-ai-history" open={targetProposalId ? true : undefined}>
          <summary>最近已处理记录（{history.length}）</summary>
          <ul>
            {history.map((row) => (
              <li key={row.id}>
                <span>{(row.status === 'pending' || row.status === 'partial') ? '已过期' : PROPOSAL_STATUS_LABELS[row.status]}</span>
                <strong>{row.summary}</strong>
                <small>{formatTime(row.updatedAt)}</small>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
