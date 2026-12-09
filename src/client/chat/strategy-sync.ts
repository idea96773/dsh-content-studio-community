import { useSyncExternalStore } from 'react';

export type StrategyLivePhase = 'idle' | 'executing' | 'draft_ready' | 'draft_updated' | 'applied' | 'failed';

export interface StrategySyncSnapshot {
  readonly version: number;
  readonly phase: StrategyLivePhase;
  readonly toolName?: string;
  readonly proposalId?: string;
  readonly accountId?: string;
  readonly sessionId?: string;
  readonly message?: string;
  readonly updatedAt: number;
}

let state: StrategySyncSnapshot = {
  version: 0,
  phase: 'idle',
  updatedAt: 0,
};

const listeners = new Set<() => void>();

function publish(next: StrategySyncSnapshot) {
  state = next;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* isolate listener errors */
    }
  });
}

/** 广播真实业务事件（工具开始/结算、草案应用/取消、会话绑定），触发所有协同面板即时刷新。 */
export function emitStrategySync(
  update: Partial<Omit<StrategySyncSnapshot, 'version' | 'updatedAt'>> & { phase?: StrategyLivePhase } = {},
): void {
  publish({
    ...state,
    ...update,
    phase: update.phase ?? state.phase,
    version: state.version + 1,
    updatedAt: Date.now(),
  });
}

export function subscribeStrategySync(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStrategySyncSnapshot(): StrategySyncSnapshot {
  return state;
}

export function useStrategySync(): StrategySyncSnapshot {
  return useSyncExternalStore(subscribeStrategySync, getStrategySyncSnapshot, getStrategySyncSnapshot);
}
