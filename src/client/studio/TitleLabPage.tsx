import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type TitleBatch,
  type TitleBatchSummary,
  type TitleMode,
  type TitleInput,
  type TitlePromptOverview,
  type TitleReview,
} from '@/shared/title-lab';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import type { WewriteRpc } from '../lib/rpc';
import { useAccountContext } from './account-context';
import { BatchEvidence, CandidateMatrix } from './TitleLabCandidates';
import { TitleLabGenerate } from './TitleLabGenerate';
import { TitleLabPromptPanel } from './TitleLabPromptPanel';
import { TitleLabReview } from './TitleLabReview';
import { Card, Empty, StudioButton } from './ui';
import './title-lab.css';

const modes = { feishu: '通用标题', skill: '增强标题 · Skill' } as const;
const kindLabels = { article: '文章', original: '原标题', topic: '选题' } as const;
const shortLabel = (s: string) => s.trim().split(/\r?\n/)[0].slice(0, 65);
const inputName = (b: TitleBatch) => shortLabel(b.input.text) || '关联稿件';
const dateLabel = (s: string) => new Date(s).toLocaleString('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
function Heading({ children }: { children?: React.ReactNode }) {
  return <header className="cs-heading"><div><h1>标题实验室</h1>
    <p>从候选标题中挑选表达角度，逐项核对标题承诺。</p></div>{children}</header>;
}

export function TitleLabPage() {
  const { directory, strategyRpc } = useAccountContext()!;
  const { navigate } = useStore();
  const account = directory.accounts.find(a => a.account_id === directory.current && a.status === 'active');
  if (!account) return <main className="cs-home tl-page" aria-label="标题实验室"><Heading/>
    <Card title="选择工作账号"><Empty icon="users">请先选择工作账号，再打开该账号的标题实验记录。</Empty>
      <div className="tl-actions"><StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton></div>
    </Card></main>;
  return (
    <AccountLab
      key={account.account_id}
      rpc={strategyRpc}
      accountId={account.account_id}
      name={account.name}
      onOpenSettings={() => navigate({ kind: 'settings' })}
    />
  );
}

function AccountLab({
  rpc,
  accountId,
  name,
  onOpenSettings,
}: {
  rpc: WewriteRpc;
  accountId: string;
  name: string;
  onOpenSettings(): void;
}) {
  const [mode, setMode] = useState<TitleMode>('feishu');
  return <ModeLab key={mode} {...{ rpc, accountId, name, mode, setMode, onOpenSettings }} />;
}

function ModeLab({
  rpc,
  accountId,
  name,
  mode,
  setMode,
  onOpenSettings,
}: {
  rpc: WewriteRpc;
  accountId: string;
  name: string;
  mode: TitleMode;
  setMode(value: TitleMode): void;
  onOpenSettings(): void;
}) {
  const [history, setHistory] = useState<TitleBatchSummary[]>([]);
  const [batch, setBatch] = useState<TitleBatch | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState<'load' | 'generate' | 'save' | null>('load');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [compose, setCompose] = useState(false);
  const [promptOverview, setPromptOverview] = useState<TitlePromptOverview | null>(null);
  const [promptLoading, setPromptLoading] = useState(false);
  const running = useRef<AbortController | null>(null);
  const promptAbort = useRef<AbortController | null>(null);

  const refreshPromptStatus = useCallback(() => {
    promptAbort.current?.abort();
    const controller = new AbortController();
    promptAbort.current = controller;
    setPromptLoading(true);
    void rpc
      .call<TitlePromptOverview>('titles/prompt/status', { account_id: accountId }, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && res && typeof res === 'object' && 'modes' in res) {
          setPromptOverview(res);
        }
      })
      .catch(() => {
        /* 保持页面主错误区专注批次读写与生成错误 */
      })
      .finally(() => {
        if (promptAbort.current === controller) {
          promptAbort.current = null;
          setPromptLoading(false);
        }
      });
  }, [rpc, accountId]);

  useEffect(() => {
    refreshPromptStatus();
    return () => {
      promptAbort.current?.abort();
      promptAbort.current = null;
    };
  }, [refreshPromptStatus]);
  const adoptBatch = useCallback((next: TitleBatch, preferred?: string) => {
    setBatch(next);
    setSelected(preferred && next.candidates.some(c => c.id === preferred) ? preferred :
      next.selection?.candidateId ?? next.recommendations[0].candidateId);
  }, []);
  const request = useCallback(async (
    kind: 'load' | 'generate' | 'save', task: (signal: AbortSignal) => Promise<void>,
  ) => {
    if (running.current) return false;
    const operation = new AbortController();
    running.current = operation;
    setBusy(kind); setError(''); setNotice('');
    try {
      await task(operation.signal);
      return !operation.signal.aborted;
    } catch (err) {
      if (!operation.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      if (running.current === operation) { running.current = null; setBusy(null); }
    }
  }, []);
  const reload = useCallback((preferredId?: string, preferredCandidate?: string) => request('load', async signal => {
    const list = await rpc.call<TitleBatchSummary[]>('titles/list', { account_id: accountId }, signal);
    const records = list.filter(b => b.mode === mode).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const record = records.find(b => b.id === preferredId) ?? records[0];
    const next = record && await rpc.call<TitleBatch>('titles/read', { account_id: accountId, batchId: record.id }, signal);
    if (signal.aborted) return;
    setHistory(records); setLoaded(true);
    if (next) {
      adoptBatch(next, preferredCandidate);
      setHistory(records.map(r => r.id === next.id ? { ...r, revision: next.revision, updatedAt: next.updatedAt } : r));
    } else { setBatch(null); setSelected(''); }
  }), [rpc, accountId, mode, request, adoptBatch]);
  useEffect(() => {
    void reload();
    return () => { running.current?.abort(); running.current = null; };
  }, [reload]);

  function remember(next: TitleBatch) {
    const item: TitleBatchSummary = { id: next.id, mode: next.mode, inputLabel: inputName(next),
      revision: next.revision, updatedAt: next.updatedAt };
    setHistory(rows => [item, ...rows.filter(r => r.id !== next.id)]);
  }
  function openBatch(batchId: string, revision?: number) {
    void request('load', async signal => {
      const next = await rpc.call<TitleBatch>('titles/read', { account_id: accountId, batchId, revision }, signal);
      if (signal.aborted) return;
      adoptBatch(next, batch?.id === batchId ? selected : undefined);
      if (revision === undefined) remember(next);
      setCompose(false);
    });
  }
  function generate(input: TitleInput) {
    void request('generate', async signal => {
      const next = await rpc.call<TitleBatch>('titles/generate', { account_id: accountId, mode, input }, signal);
      if (signal.aborted) return;
      remember(next); adoptBatch(next); setCompose(false);
      setNotice('已生成 ' + next.candidates.length + ' 个候选标题。');
    });
  }
  function cancelGeneration() {
    if (busy !== 'generate') return;
    running.current?.abort(); running.current = null;
    setBusy(null); setNotice('已取消生成。');
  }
  const latest = history.find(h => h.id === batch?.id)?.revision ?? batch?.revision ?? 1;
  const historical = !!batch && latest > batch.revision;
  async function save(candidateId: string, change: { text: string } | { review: TitleReview } | { reason: string }) {
    if (!batch || historical) return false;
    return request('save', async signal => {
      const adopting = 'reason' in change;
      const next = await rpc.call<TitleBatch>(adopting ? 'titles/select' : 'titles/review', {
        account_id: accountId, batchId: batch.id, revision: batch.revision, candidateId,
        ...change, ...(adopting ? { intent: 'adopt' } : {}),
      }, signal);
      if (signal.aborted) return;
      remember(next); adoptBatch(next, candidateId);
      setNotice(adopting ? '已记录采用决定。' : 'text' in change ? '标题已修订，三项核验待复查。' : '已保存医疗复核。');
    });
  }
  const candidate = batch?.candidates.find(c => c.id === selected);
  return <main className="cs-home tl-page" aria-label="标题实验室">
    <Heading>{batch && <StudioButton primary disabled={!!busy} onClick={() => setCompose(true)}>
      <Icon name="plus"/>新建批次</StudioButton>}</Heading>
    <nav className="tl-modes" aria-label="标题模式">{(Object.keys(modes) as TitleMode[]).map(m =>
      <button type="button" key={m} aria-pressed={mode === m} disabled={busy === 'save' || busy === 'generate'}
        onClick={() => setMode(m)}>{modes[m]}</button>)}</nav>
    <TitleLabPromptPanel
      key={accountId + '/' + mode}
      rpc={rpc}
      accountId={accountId}
      mode={mode}
      overview={promptOverview}
      loading={promptLoading}
      onReload={refreshPromptStatus}
      onUpdated={setPromptOverview}
      onOpenSettings={onOpenSettings}
    />
    {error && <div className="tl-error" role="alert">{error}
      <StudioButton disabled={!!busy} onClick={() => void reload(batch?.id, selected)}>重新读取</StudioButton></div>}
    {notice && <div className="tl-notice" role="status">{notice}</div>}
    {busy === 'load' && <div className="tl-notice" role="status">正在读取标题批次…</div>}
    {loaded && (!batch || compose) && <>
      {!batch && <div className="tl-brief tl-empty"><Icon name="file-pen" size={20}/><div>
        <b>当前模式还没有标题批次</b><p>为「{name}」选择一篇稿件或输入选题，即可生成第一批候选。</p>
      </div></div>}
      <TitleLabGenerate mode={mode} busy={busy === 'generate'} generate={generate}
        cancel={cancelGeneration}
        close={batch ? () => setCompose(false) : undefined}/>
    </>}
    {batch && candidate && <>
      <div className="tl-batch-tools"><label>生成批次<select aria-label="生成批次" disabled={!!busy} value={batch.id}
        onChange={e => openBatch(e.target.value)}>{history.map(h =>
          <option key={h.id} value={h.id}>{dateLabel(h.updatedAt)} · {h.inputLabel}</option>)}
      </select></label>
      <label>修订版本<select aria-label="修订版本" disabled={!!busy} value={batch.revision}
        onChange={e => openBatch(batch.id, Number(e.target.value) === latest ? undefined : Number(e.target.value))}>
        {Array.from({length:latest}, (_, n) => <option key={n} value={latest - n}>v{latest - n}{n === 0 ? ' · 最新' : ''}</option>)}
      </select></label>
      <StudioButton disabled={!!busy} onClick={() => void reload(batch.id, selected)}><Icon name="refresh-cw" size={12}/>重新读取</StudioButton>
      </div>
      {historical && <div className="tl-notice">正在查看历史版本 v{batch.revision}。<StudioButton disabled={!!busy}
        onClick={() => openBatch(batch.id)}>返回最新版本</StudioButton></div>}
      <details className="tl-brief" key={batch.id}><summary><div><b>{inputName(batch)}</b>
        <p>{name} · {kindLabels[batch.input.kind]} · {batch.brief[0]}</p></div><span>素材简报</span></summary>
        <div className="tl-source"><ol>{batch.brief.map((line,i) => <li key={i}>{line}</li>)}</ol>
          <dl className="tl-facts"><dt>生成输入</dt><dd>{batch.input.text || '关联稿件已移除'}</dd>
            <dt>素材证据</dt><dd>{batch.input.evidence || '尚未提供'}</dd>
            <dt>生成版本</dt><dd>{batch.promptVersion} · SHA-256 {batch.promptSha256}</dd>
            {batch.articleRevision && <><dt>稿件版本</dt><dd>{batch.articleRevision}</dd></>}
            {batch.strategyRevision && <><dt>策略版本</dt><dd>v{batch.strategyRevision}</dd></>}
          </dl></div>
      </details>
      <div className="tl-grid">
        <CandidateMatrix key={batch.id} batch={batch} selected={selected} choose={setSelected}/>
        <TitleLabReview key={batch.id + '/' + batch.revision + '/' + candidate.id}
          {...{batch, candidate, error, save}} locked={historical} busy={!!busy}/>
      </div>
      <BatchEvidence batch={batch} candidate={candidate}/>
    </>}
  </main>;
}
