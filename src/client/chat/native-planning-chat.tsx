import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { PlanningStage } from '@/shared/strategy-assistant';
import type { ClientContext, WewriteViewProps } from '../lib/context';
import {
  focusOverlayEntry,
  hasPlanningSidebar,
  openPlanningSidebar,
  setOverlayOpen,
} from './overlay-bridge';

export interface PlanningChatRequest {
  sessionId?: string;
  prompt: string;
  whenDraftExists?: 'append' | 'replace';
  accountId?: string;
  stage?: PlanningStage;
  proposalId?: string;
  openSidebar?: boolean;
  bind(sessionId: string): Promise<void>;
}

/** Harness 0.2.2 services. A retained reference keeps the destination alive across the account check. */
export class NativeSessionAdapter {
  private host?: ClientContext;
  private listeners = new Set<() => void>();
  private notify = () => this.listeners.forEach(listener => listener());

  connect(host: ClientContext) {
    this.host = host;
    const unsubscribe = host.sessions?.list.subscribe(this.notify);
    this.notify();
    return () => {
      unsubscribe?.();
      if (this.host === host) this.host = undefined;
      this.notify();
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  current = () => {
    const rows = this.host?.sessions?.list.getSnapshot().byId ?? {};
    return Object.values(rows).find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id;
  };

  async open(request: PlanningChatRequest, view?: WewriteViewProps) {
    const host = this.host;
    const sessions = host?.sessions;
    const navigation = host?.uiWorkspace;
    const input = host?.conversation?.input;
    const workspaces = host?.workspaces?.list?.getSnapshot();
    if (!sessions?.using || !navigation?.openSession || !input?.requestDraftInitialization || !workspaces)
      throw new Error('当前 Harness 未提供原生会话接口，请检查宿主版本。');
    let id = request.sessionId;
    if (id) {
      if (!sessions.list.getSnapshot().byId[id] || workspaces.archivedSessionIds?.includes(id))
        throw new Error('原策划会话已归档或不可用，请新建策划会话。');
    } else {
      const current = view?.sessionId ?? this.current();
      const workspace = workspaces.items.find(row => current && row.sessionIds.includes(current)) ?? workspaces.items[0];
      if (!workspace) throw new Error('请先在 Harness 中打开一个工作区。');
      id = await sessions.create({workspaceId: workspace.workspaceId});
    }
    const target = id;
    const draftMode = request.whenDraftExists ?? 'append';
    await sessions.using(target, {source: 'contentStudio'}, async ({binding}) => {
      await request.bind(target);
      if (request.prompt && input.requestDraftInitialization(binding, {prompt: request.prompt, whenDraftExists: draftMode}) === 'blocked')
        throw new Error('原生输入框正忙，请稍后重试。');
      if (view?.sessionId === target) view.openView?.('chat');
      navigation.openSession(target);
      setOverlayOpen(false);
    });
    if (request.openSidebar !== false && hasPlanningSidebar()) {
      try {
        openPlanningSidebar({
          sessionId: target,
          ...(request.accountId ? { accountId: request.accountId } : {}),
          ...(request.stage ? { stage: request.stage } : {}),
          ...(request.proposalId ? { proposalId: request.proposalId } : {}),
        });
      } catch {
        /* 右侧并排栏可选增强，失败不阻塞原生会话打开 */
      }
    }
    return target;
  }
}

const unavailable = new NativeSessionAdapter();
const NativeContext = createContext<{adapter: NativeSessionAdapter; view?: WewriteViewProps}>({adapter: unavailable});

export function NativePlanningProvider({adapter, view, children}: {adapter: NativeSessionAdapter; view?: WewriteViewProps; children: ReactNode}) {
  return <NativeContext.Provider value={{adapter, view}}>{children}</NativeContext.Provider>;
}

export function useNativeSessionId() {
  const {adapter, view} = useContext(NativeContext);
  const current = useSyncExternalStore(adapter.subscribe, adapter.current, adapter.current);
  return view?.sessionId ?? current;
}

export function useNativePlanningChat() {
  const {adapter, view} = useContext(NativeContext);
  return useCallback((request: PlanningChatRequest) => adapter.open(request, view), [adapter, view]);
}

/** The session tab has its own official view switcher. Main panels and legacy overlays use the layout bridge. */
export function useCloseStudio() {
  const {view} = useContext(NativeContext);
  return () => {
    if (view?.openView) view.openView('chat');
    else {
      setOverlayOpen(false);
      focusOverlayEntry();
    }
  };
}
