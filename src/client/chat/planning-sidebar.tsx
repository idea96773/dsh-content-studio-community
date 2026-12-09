import { useCallback, useEffect, useState } from 'react';
import type { LaunchBook } from '@/shared/launch-plan';
import type { StoredStrategy } from '@/shared/strategy';
import type { PlanningStage, StrategyProposalApplyResult } from '@/shared/strategy-assistant';
import type { WewriteRpc } from '../lib/rpc';
import { WewriteProvider } from '../store';
import { AccountBoundary, useAccountContext } from '../studio/account-context';
import { StrategyAssistantPanel } from '../studio/StrategyAssistantPanel';
import { StudioButton } from '../studio/ui';
import { NativePlanningProvider, type NativeSessionAdapter } from './native-planning-chat';
import { openOverlayWithStrategy, usePlanningSidebarTarget } from './overlay-bridge';
import { useStrategySync } from './strategy-sync';
import '../studio/strategy.css';
import '../studio/studio.css';

function PlanningSidebarInner({ rpc, sessionId }: { rpc: WewriteRpc; sessionId?: string }) {
  const accounts = useAccountContext();
  const target = usePlanningSidebarTarget();
  const sync = useStrategySync();
  const [storedStrategy, setStoredStrategy] = useState<StoredStrategy | null>(null);
  const [launchBook, setLaunchBook] = useState<LaunchBook | null>(null);
  const [stage, setStage] = useState<PlanningStage>(target?.stage ?? 'strategy');
  const [refreshTick, setRefreshTick] = useState(0);

  const profile = accounts?.directory.accounts.find(
    (a) => a.account_id === accounts.directory.current && a.status === 'active',
  );

  useEffect(() => {
    if (target?.stage) setStage(target.stage);
  }, [target?.stage]);

  const loadFormal = useCallback(async (accountId: string) => {
    try {
      const [s, l] = await Promise.all([
        rpc.call<StoredStrategy | null>('strategy/read', { account_id: accountId }).catch(() => null),
        rpc.call<LaunchBook | null>('launch/read', { account_id: accountId }).catch(() => null),
      ]);
      setStoredStrategy(s);
      setLaunchBook(l);
    } catch {
      /* ignore */
    }
  }, [rpc]);

  useEffect(() => {
    if (!profile) {
      setStoredStrategy(null);
      setLaunchBook(null);
      return;
    }
    void loadFormal(profile.account_id);
  }, [profile?.account_id, loadFormal, refreshTick, sync.version]);

  if (!profile) {
    return (
      <div className="dsh-wewrite-panel st-sidebar-pane" data-testid="planning-sidebar-pane">
        <div className="st-ai-panel st-ai-panel--compact">
          <h2>AI 策划协同</h2>
          <p className="st-ai-sub">当前处于原工作区，请先在 Content Studio 选择或创建一个工作账号。</p>
          <StudioButton primary onClick={() => openOverlayWithStrategy()}>
            打开 Content Studio 选择账号
          </StudioButton>
        </div>
      </div>
    );
  }

  const mismatchTarget = target?.accountId && target.accountId !== profile.account_id;
  const targetOwner = mismatchTarget
    ? accounts?.directory.accounts.find((a) => a.account_id === target.accountId)?.name
    : undefined;

  return (
    <div className="dsh-wewrite-panel st-sidebar-pane" data-testid="planning-sidebar-pane" data-session-id={sessionId ?? ''}>
      {mismatchTarget ? (
        <div className="st-ai-panel st-ai-panel--compact">
          <div className="st-ai-error" role="alert">
            该策划草案属于其他账号「{targetOwner ?? '原账号'}」，当前工作账号为「{profile.name}」。请先切换回对应账号后再核对。
          </div>
          <StudioButton onClick={() => openOverlayWithStrategy({ accountId: profile.account_id })}>
            打开工作台切换账号
          </StudioButton>
        </div>
      ) : (
        <StrategyAssistantPanel
          rpc={rpc}
          accountId={profile.account_id}
          accountName={profile.name}
          accountTrack={profile.track}
          currentStrategy={storedStrategy?.strategy ?? null}
          currentLaunchPlan={launchBook?.current?.status !== 'archived' ? launchBook?.current?.plan ?? null : null}
          stage={stage}
          compact
          open
          targetProposalId={target?.proposalId}
          onClose={() => undefined}
          onApplied={(_result: StrategyProposalApplyResult) => {
            setRefreshTick((n) => n + 1);
          }}
          onNavigateStage={(nextStage) => {
            setStage(nextStage);
            openOverlayWithStrategy({ accountId: profile.account_id, stage: nextStage });
          }}
        />
      )}
    </div>
  );
}

export function PlanningSidebarSurface({
  rpc,
  adapter,
  sessionId,
}: {
  rpc: WewriteRpc;
  adapter: NativeSessionAdapter;
  sessionId?: string;
}) {
  return (
    <NativePlanningProvider
      adapter={adapter}
      view={sessionId ? { sessionId, t: (k) => k } : undefined}
    >
      <AccountBoundary rpc={rpc}>
        {(client, accountId) => (
          <WewriteProvider key={accountId ?? 'workspace'} rpc={client} t={(k) => k} narrow studio>
            <PlanningSidebarInner rpc={rpc} sessionId={sessionId} />
          </WewriteProvider>
        )}
      </AccountBoundary>
    </NativePlanningProvider>
  );
}

export function PlanningSidebarTitle() {
  return <span>AI 策划协同</span>;
}
