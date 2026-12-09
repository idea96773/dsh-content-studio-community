import { useEffect, useState } from 'react';
import type { StrategyChatStatus } from '@/shared/strategy-assistant';
import {
  hasPlanningSidebar,
  isOverlayAvailable,
  openOverlayWithStrategy,
  openPlanningSidebar,
} from '../chat/overlay-bridge';
import { useStrategySync } from '../chat/strategy-sync';
import type { WewriteRpc } from '../lib/rpc';

const bindingLabels = {
  bound: '已绑定',
  unbound: '未绑定',
  'other-account': '已绑定其他账号',
  unavailable: '会话不可用',
};

export function StrategyChatStatusButton({ rpc, sessionId }: { rpc: WewriteRpc; sessionId: string }) {
  const [status, setStatus] = useState<StrategyChatStatus | null>(null);
  const syncEvent = useStrategySync();

  useEffect(() => {
    let request = 0;
    let inFlight = false;
    async function refresh() {
      const current = ++request;
      inFlight = true;
      try {
        const result = await rpc.call<StrategyChatStatus>('strategy/assistant/chat-status', { sessionId });
        if (current === request) setStatus(result?.sessionId === sessionId ? result : null);
      } catch {
        if (current === request) setStatus(null);
      } finally {
        if (current === request) inFlight = false;
      }
    }
    void refresh();
    const onFocus = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(() => { if (!document.hidden && !inFlight) void refresh(); }, 5000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      request++;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [rpc, sessionId, syncEvent.version]);

  const current = status?.sessionId === sessionId ? status : null;
  const account = current?.accountName ?? '原工作区';
  const bound = current?.status === 'bound';
  const running = syncEvent.phase === 'executing';
  const permission = !current?.agentToolsEnabled ? '工具已关闭' : bound ? '可读取和提交草案' : '当前对话无策划权限';
  const summary = current ? `${account} · ${current.accountId ? bindingLabels[current.status] : '未选工作账号'}` : '查看账号策划';
  const detail = current
    ? running
      ? '正在执行策划工具…'
      : `${permission} · 待确认 ${bound ? current.pendingCount : '—'} · ${bound ? '核对草案' : '进入策划'}`
    : '';
  const pillState = !current?.agentToolsEnabled || !bound
    ? 'warn'
    : current.pendingCount > 0
      ? 'pending'
      : 'ok';

  function handleOpen() {
    if (bound && hasPlanningSidebar()) {
      openPlanningSidebar({
        sessionId,
        ...(current?.accountId ? { accountId: current.accountId } : {}),
      });
      return;
    }
    openOverlayWithStrategy(current?.accountId ? { accountId: current.accountId } : undefined);
  }

  return (
    <button
      type="button"
      className="ww-planning-status"
      data-state={pillState}
      disabled={!isOverlayAvailable() && !hasPlanningSidebar()}
      title={[summary, current?.otherAccountName ? `会话绑定账号：${current.otherAccountName}` : '', detail].filter(Boolean).join(' · ')}
      onClick={handleOpen}
    >
      <span className="ww-planning-status__primary">{summary}</span>
      {current?.otherAccountName && (
        <span className="ww-planning-status__sub">会话绑定账号：{current.otherAccountName}</span>
      )}
      {detail && <span className="ww-planning-status__detail">{detail}</span>}
    </button>
  );
}
