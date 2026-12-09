import { useEffect, useRef, useState } from 'react';
import type { LaunchBook, LaunchPlan } from '@/shared/launch-plan';
import type { StoredStrategy, Strategy } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';

type Draft = { revision: number; strategyRevision: number; plan: LaunchPlan };
const caches = new WeakMap<WewriteRpc, Map<string, Draft>>();

function cacheFor(rpc: WewriteRpc) {
  let cache = caches.get(rpc);
  if (!cache) {
    cache = new Map();
    caches.set(rpc, cache);
  }
  return cache;
}

function newPlan(strategy: Strategy): LaunchPlan {
  const startDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  return {
    cycleDays: 30, startDate, weeklyFrequency: 2, articleCount: 10, goal: strategy.goals,
    stages: ['起步'], instructions: '', source: { template: 'manual', version: '1.0', mode: 'manual' },
    articles: [],
  };
}

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useLaunchEditor(rpc: WewriteRpc, id: string, dialogOpen: boolean) {
  const cache = cacheFor(rpc);
  const [book, setBook] = useState<LaunchBook | null>(null);
  const [strategy, setStrategy] = useState<StoredStrategy | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const live = useRef(false);
  const pending = useRef(false);
  const writeSequence = useRef(0);
  const editingDialog = useRef(dialogOpen);
  useEffect(() => { editingDialog.current = dialogOpen; }, [dialogOpen]);

  useEffect(() => {
    live.current = true;
    let active = true;
    let readSequence = 0;
    async function read(onFocus = false) {
      if (pending.current || (onFocus && editingDialog.current)) return;
      const sequence = ++readSequence;
      const revisionAtStart = writeSequence.current;
      try {
        const [nextBook, latest] = await Promise.all([
          rpc.call<LaunchBook>('launch/read', { account_id: id }),
          rpc.call<StoredStrategy | null>('strategy/read', { account_id: id }),
        ]);
        if (!active || sequence !== readSequence || revisionAtStart !== writeSequence.current ||
            pending.current || (onFocus && editingDialog.current)) return;
        const existing = nextBook.current;
        const saved = existing && existing.status !== 'archived' ? existing : null;
        const local = cache.get(id);
        setBook(nextBook);
        setStrategy(latest);
        setLoadFailed(false);
        setDraft(local ?? (latest ? {
          revision: existing?.revision ?? 0,
          strategyRevision: saved?.strategyRevision ?? latest.revision,
          plan: saved?.plan ?? newPlan(latest.strategy),
        } : null));
        if (local && local.revision !== (existing?.revision ?? 0)) {
          setNotice('其他窗口已保存新版本。编辑区保留你的修改，可对照版本记录后重新读取。');
        }
      } catch (error) {
        if (active && sequence === readSequence) {
          setLoadFailed(true);
          setNotice(messageOf(error));
        }
      }
    }
    void read();
    const focus = () => void read(true);
    window.addEventListener('focus', focus);
    return () => {
      active = false;
      live.current = false;
      window.removeEventListener('focus', focus);
    };
  }, [cache, id, rpc, reload]);

  const dirty = !!draft && cache.has(id);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function change(plan: LaunchPlan, strategyRevision = draft?.strategyRevision) {
    if (!draft || !strategyRevision || pending.current) return;
    const next = { ...draft, plan, strategyRevision };
    cache.set(id, next);
    setDraft(next);
    setNotice('');
  }
  function reread() {
    if (pending.current || (dirty && !window.confirm('放弃本账号未保存的起号计划修改，读取最新版本？'))) return;
    cache.delete(id);
    setNotice('');
    setReload(n => n + 1);
  }
  async function persist(action: 'save' | 'confirm' | 'archive') {
    if (pending.current || !draft || !strategy) return;
    if (action === 'archive' && !window.confirm('归档当前起号计划？所有已保存版本仍可在版本记录中查阅。')) return;
    pending.current = true;
    writeSequence.current++;
    setBusy(true);
    setNotice('');
    const payload = { account_id: id, revision: draft.revision };
    try {
      const next = await rpc.call<LaunchBook>('launch/' + action, action === 'save' ? {
        ...payload, strategyRevision: draft.strategyRevision,
        plan: { ...draft.plan, stages: draft.plan.stages.map(s => s.trim()).filter(Boolean) },
      } : payload);
      if (cache.get(id) === draft) cache.delete(id);
      if (!live.current || !next.current) return;
      const current = next.current;
      const archived = current.status === 'archived';
      setBook(next);
      setDraft({
        revision: current.revision,
        strategyRevision: archived ? strategy.revision : current.strategyRevision,
        plan: archived ? newPlan(strategy.strategy) : current.plan,
      });
      setNotice({ save: '草案已保存', confirm: '计划已确认', archive: '计划已归档，可以开始新计划。' }[action]);
    } catch (error) {
      if (live.current) setNotice(messageOf(error));
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  }
  return { book, strategy, draft, dirty, notice, busy, loadFailed, change, reread, persist };
}
