import { useEffect, useState } from 'react';
import type { PlanningStage, StrategyAssistantOverview } from '@/shared/strategy-assistant';
import { useStrategySync } from '../chat/strategy-sync';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { useAccountContext } from './account-context';

function isActionableCount(overview: StrategyAssistantOverview | null): number {
  if (!overview) return 0;
  const now = Date.now();
  return overview.proposals.filter(
    (p) => (p.status === 'pending' || p.status === 'partial') && Date.parse(p.expiresAt) > now,
  ).length;
}

export function PlanningTabs({ current }: { current: PlanningStage }) {
  const { navigate } = useStore();
  const accounts = useAccountContext();
  const account = accounts?.directory.current;
  const strategyRpc = accounts?.strategyRpc;
  const sync = useStrategySync();
  const [overview, setOverview] = useState<StrategyAssistantOverview | null>(null);

  useEffect(() => {
    if (!account || !strategyRpc) {
      setOverview(null);
      return;
    }
    let alive = true;
    void strategyRpc
      .call<StrategyAssistantOverview>('strategy/assistant/list', { account_id: account })
      .then((res) => {
        if (alive && res?.accountId === account) setOverview(res);
      })
      .catch(() => {
        /* non-blocking summary */
      });
    // Persist user's active planning stage for accurate task restoration across restarts
    void strategyRpc
      .call('strategy/assistant/task-state', { account_id: account, stage: current })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [account, strategyRpc, current, sync.version]);

  const pendingCount = isActionableCount(overview);
  const strategyDone = (overview?.strategyRevision ?? 0) > 0;
  const launchDone = overview?.launchStatus === 'confirmed';
  const launchDraft = overview?.launchStatus === 'draft';
  const calendarDone = (overview?.calendarCount ?? 0) > 0;

  const steps: Array<{
    kind: PlanningStage;
    stepNum: string;
    label: string;
    meta: string;
    done: boolean;
  }> = [
    {
      kind: 'strategy',
      stepNum: '1',
      label: '定位与栏目',
      meta: !account
        ? '选择账号后开始'
        : strategyDone
          ? `已保存 v${overview?.strategyRevision}`
          : pendingCount > 0
            ? `待确认草案 ${pendingCount}`
            : '待配置',
      done: strategyDone,
    },
    {
      kind: 'launch',
      stepNum: '2',
      label: '起号计划',
      meta: !account
        ? '需先选账号'
        : launchDone
          ? `已确认 v${overview?.launchRevision}`
          : launchDraft
            ? `草稿 v${overview?.launchRevision}`
            : strategyDone
              ? '可开始规划'
              : '待完成定位',
      done: launchDone,
    },
    {
      kind: 'schedule',
      stepNum: '3',
      label: '内容排期',
      meta: !account
        ? '选择账号后可用'
        : calendarDone
          ? `已同步 ${overview?.calendarCount} 篇`
          : launchDone
            ? '可导入排期'
            : '待确认计划',
      done: calendarDone,
    },
  ];

  return (
    <nav className="st-tabs st-stepper" aria-label="账号策划页签">
      {steps.map((step) => {
        const isCurrent = step.kind === current;
        const disabled = step.kind === 'schedule' && !account;
        const body = (
          <>
            <span className="st-step-num" data-done={step.done ? 'true' : 'false'}>
              {step.done ? <Icon name="check" size={12} /> : step.stepNum}
            </span>
            <span className="st-step-copy">
              <span className="st-step-label">{step.label}</span>
              <small className="st-step-meta">{step.meta}</small>
            </span>
          </>
        );
        return isCurrent ? (
          <strong key={step.kind} className="st-step-item" aria-current="page" data-done={step.done ? 'true' : 'false'}>
            {body}
          </strong>
        ) : (
          <button
            key={step.kind}
            type="button"
            className="st-step-item"
            disabled={disabled}
            data-done={step.done ? 'true' : 'false'}
            onClick={() => navigate({ kind: step.kind })}
          >
            {body}
          </button>
        );
      })}
    </nav>
  );
}
