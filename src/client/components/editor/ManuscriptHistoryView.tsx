import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ArticleDetail } from '@/shared/contract';
import type { ManuscriptHistory } from '@/shared/manuscript-history';
import type { WewriteRpc } from '../../lib/rpc';
import { Icon } from '../Icon';
import { ManuscriptComparison } from './ManuscriptComparison';
import { ManuscriptConfirm } from './ManuscriptConfirm';
import './manuscript-history.css';

type Version = ManuscriptHistory['versions'][number];
const sources: Record<Version['kind'], string> = {
  baseline: '首次留存', import: '导入初稿', generated: '生成初稿', edit: '编辑修改', restore: '恢复稿',
};
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
function versionDate(at: string) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : dateFormat.format(date);
}
function describe(version: Version) {
  return sources[version.kind] + (version.signed ? ' · 已签核' : '');
}
type Confirm = { number: number; expectedUpdatedAt: string };

export function ManuscriptHistoryView({ rpc, id, leading, editorError, onClose, reloadSaved }: {
  rpc: WewriteRpc; id: string; leading: ReactNode; editorError?: string; onClose(): void; reloadSaved(): Promise<unknown>;
}) {
  const [history, setHistory] = useState<ManuscriptHistory>();
  const [number, setNumber] = useState<number>();
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [confirm, setConfirm] = useState<Confirm>();
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const read = useRef<AbortController>();
  const write = useRef<AbortController>();
  const lastHead = useRef<string>();

  const refresh = useCallback(async (hideWhileReading: boolean) => {
    if (write.current) return;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    if (hideWhileReading) setHistory(undefined);
    try {
      const result = await rpc.call<ManuscriptHistory>('article/history', { id }, controller.signal);
      if (controller.signal.aborted) return;
      const versions = [...result.versions].sort((a, b) => b.number - a.number);
      if (!versions.some(v => v.number === result.current)) throw Error('当前母稿版本不可读取，请核对账号及资料权限。');
      if (lastHead.current && lastHead.current !== result.updatedAt)
        setNotice('当前母稿已更新，请重新比较后再恢复。');
      lastHead.current = result.updatedAt;
      setHistory({ ...result, versions });
      setNumber(old => versions.some(v => v.number === old) ? old : (versions.find(v => v.number !== result.current)?.number ?? result.current));
      setConfirm(old => old?.expectedUpdatedAt === result.updatedAt && versions.some(v => v.number === old.number) ? old : undefined);
      setError('');
    } catch (e) {
      if (controller.signal.aborted) return;
      setHistory(undefined);
      setConfirm(undefined);
      setError(e instanceof Error ? e.message : '版本记录读取失败。');
    }
  }, [rpc, id]);

  useEffect(() => {
    void refresh(true);
    const focus = () => { if (!document.hidden) void refresh(true); };
    const tick = window.setInterval(() => { if (!document.hidden) void refresh(false); }, 10000);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      read.current?.abort();
      write.current?.abort();
      window.clearInterval(tick);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [refresh]);

  async function restore() {
    if (!confirm || write.current) return;
    const controller = new AbortController();
    write.current = controller;
    read.current?.abort();
    setRestoring(true);
    setError('');
    let applied = false;
    try {
      await rpc.call<ArticleDetail>('article/restore', { id, ...confirm }, controller.signal);
      if (controller.signal.aborted) return;
      applied = true;
      setConfirm(undefined);
      setHistory(undefined);
      lastHead.current = undefined;
      await reloadSaved();
      if (controller.signal.aborted) return;
      setNotice('已从 v' + confirm.number + ' 恢复为新版本，请重新签核母稿并复核平台稿。');
    } catch (e) {
      if (controller.signal.aborted) return;
      setHistory(undefined);
      setConfirm(undefined);
      setNotice('');
      const reason = e instanceof Error ? e.message : String(e);
      setError(applied ? '已恢复，重新读取母稿失败。' + reason : reason);
      return;
    } finally {
      if (!controller.signal.aborted) {
        write.current = undefined;
        setRestoring(false);
      }
    }
    await refresh(true);
  }

  const current = history?.versions.find(v => v.number === history.current);
  const selected = history?.versions.find(v => v.number === number);
  return <div className="ww-editor-page ms-history-page">
    <header className="ww-editor-head">
      <div className="ww-editor-head__main">{leading}<h2 className="ww-editor-head__title">{current?.title || '版本记录'}</h2></div>
      <button type="button" className="ms-history-back" disabled={restoring} onClick={onClose}><Icon name="arrow-left"/>返回正文编辑</button>
    </header>
    <div className="ms-history-scroll"><section aria-label="母稿版本" className="ms-history">
      <header className="ms-history__head"><div><h2>母稿版本</h2><p>选择一个历史版本，与当前母稿逐段核对。</p></div>
        {current && <span className="ms-history__badge">当前 v{current.number} · {sources[current.kind]}
          {current.signed && (current.at === history?.updatedAt ? ' · 已签核' : ' · 待重新签核')}</span>}
      </header>
      {notice && <p className="ms-history__notice" role="status">{notice}</p>}
      {editorError && !error && <p className="ms-history__error" role="alert">正文加载失败。{editorError}</p>}
      {error && <div className="ms-history__error" role="alert">{error}<button type="button" onClick={() => void refresh(true)}>重新比较</button></div>}
      {!history && !error && <p className="ms-history__loading" role="status">正在读取母稿版本…</p>}
      {history && current && selected && <>
        <div className="ms-history__grid">
          <nav className="ms-history__list" aria-label="母稿历史"><h3>版本记录</h3><div>
            {history.versions.map(v => <button key={v.number} type="button" aria-pressed={v.number === number}
              aria-label={'v' + v.number + ' ' + describe(v)} onClick={() => { setNumber(v.number); setNotice(''); }}>
              <strong>v{v.number}　{sources[v.kind]}</strong>{v.signed && <span>已签核</span>}
              <time dateTime={v.at}>{versionDate(v.at)}</time>
            </button>)}
          </div></nav>
          <ManuscriptComparison key={selected.number} current={current} selected={selected} onlyChanged={onlyChanged} onFilter={setOnlyChanged}/>
        </div>
        <footer className="ms-history__foot"><small>恢复将生成新版本，并进入重新审核。</small>
          <button className="ms-history-primary" type="button" disabled={selected.number === current.number || restoring}
            onClick={() => setConfirm({ number: selected.number, expectedUpdatedAt: history.updatedAt })}>从此版本恢复…</button>
        </footer>
      </>}
      {history && confirm && <ManuscriptConfirm title="恢复这个版本？" applyLabel="恢复为新版本" busy={restoring}
        onCancel={() => setConfirm(undefined)} onApply={() => void restore()}>
        将 v{confirm.number} 的正文、标题、摘要和排版主题复制为新母稿。现有版本及签核记录会保留，当前母稿需要重新签核，平台稿也需要复核。
      </ManuscriptConfirm>}
    </section></div>
  </div>;
}
