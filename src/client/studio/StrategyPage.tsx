import { useEffect, useRef, useState } from 'react';
import { validStrategy, type StoredStrategy, type Strategy, type Column } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { Icon } from '../components/Icon';
import { useAccountContext } from './account-context';
import { Card, Empty, StudioButton } from './ui';
import { blank, applyTemplate, templateNames } from './strategy-templates';
import { AxisDialog, ColumnDialog, TemplateDialog, Order, move } from './StrategyDialogs';
import { StrategyAssistantPanel } from './StrategyAssistantPanel';
import { PlanningTabs } from './PlanningTabs';
import type { PlanningFocusTarget } from './planning-prompts';
import './strategy.css';

type Draft = { revision: number; value: Strategy };
const localDrafts = new WeakMap<WewriteRpc, Map<string, Draft>>();
function draftsFor(rpc: WewriteRpc) {
  let drafts = localDrafts.get(rpc);
  if (!drafts) {
    drafts = new Map();
    localDrafts.set(rpc, drafts);
  }
  return drafts;
}
const positions = [
  ['position', '一句话定位'],
  ['readers', '目标读者'],
  ['persona', '账号人设'],
  ['value', '核心价值'],
  ['advantage', '差异化优势'],
  ['tone', '写作基调'],
  ['boundaries', '内容边界'],
  ['goals', '运营目标'],
] as const;
const colors = ['#156d4a', '#a7c88b', '#85abc8', '#e6b762', '#a89bc6', '#84bab0'];
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function StrategyPage() {
  const { directory, strategyRpc } = useAccountContext()!;
  const { route, navigate } = useStore();
  const profile = directory.accounts.find(
    (a) => a.account_id === directory.current && a.status === 'active',
  );
  const target = route.kind === 'strategy' && (route.accountId || route.proposalId) ? route : undefined;
  if (target && target.accountId !== profile?.account_id) {
    const owner = directory.accounts.find((account) => account.account_id === target.accountId);
    return (
      <main className="cs-home st-page">
        <Card title="切换账号后核对草案">
          <p role="alert">这个策划入口属于其他工作账号。请从工作账号菜单切换到「{owner?.name ?? '原工作账号'}」后重新核对。</p>
          <StudioButton onClick={() => navigate({ kind: 'strategy' })}>返回当前账号策划</StudioButton>
        </Card>
      </main>
    );
  }
  if (!profile)
    return (
      <main className="cs-home st-page">
        <div className="cs-heading">
          <div>
            <h1>账号策划</h1>
            <p>为当前账号建立长期内容运营策略。</p>
          </div>
        </div>
        <PlanningTabs current="strategy" />
        <Card title="选择工作账号">
          <Empty icon="users">请先选择一个启用的工作账号，或到账号管理创建账号。</Empty>
          <StudioButton onClick={() => navigate({ kind: 'accounts' })}>进入账号管理</StudioButton>
        </Card>
      </main>
    );
  return (
    <Editor
      key={profile.account_id}
      id={profile.account_id}
      name={profile.name}
      track={profile.track}
      rpc={strategyRpc}
      targetProposalId={target?.proposalId}
      fromChat={Boolean(target)}
    />
  );
}
function Editor({ id, name, track, rpc, targetProposalId, fromChat }: { id: string; name: string; track: string; rpc: WewriteRpc; targetProposalId?: string; fromChat: boolean }) {
  const { navigate } = useStore();
  const drafts = draftsFor(rpc);
  const [draft, setDraft] = useState<Draft | null>(null),
    [stored, setStored] = useState<StoredStrategy | null>(null);
  const [version, setVersion] = useState(0),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<'axes' | 'template' | Column | 'new' | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [pendingProposals, setPendingProposals] = useState(0);
  const [focusRequest, setFocusRequest] = useState<PlanningFocusTarget | null>(null);
  const live = useRef(true),
    saving = useRef(false);
  useEffect(() => {
    live.current = true;
    let active = true;
    setDraft(null);
    setNotice('');
    void rpc
      .call<StoredStrategy | null>('strategy/read', { account_id: id })
      .then((remote) => {
        if (!active) return;
        setStored(remote);
        const cached = drafts.get(id);
        setDraft(cached ?? { revision: remote?.revision ?? 0, value: remote?.strategy ?? blank() });
        if (cached && cached.revision !== (remote?.revision ?? 0))
          setNotice('已保存版本发生变化。请保留需要的修改，再重新读取。');
      })
      .catch((e) => {
        if (active) setNotice(err(e));
      });
    return () => {
      active = false;
      live.current = false;
    };
  }, [rpc, id, drafts, version]);
  const dirty = !!draft && drafts.has(id);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function change(s: Strategy) {
    if (!draft || saving.current) return;
    const next = { revision: draft.revision, value: s };
    drafts.set(id, next);
    setDraft(next);
    setNotice('');
  }
  function reload() {
    if (dirty && !window.confirm('放弃当前账号未保存的修改并读取最新策略？')) return;
    drafts.delete(id);
    setVersion((n) => n + 1);
  }
  async function save() {
    if (!draft || saving.current) return;
    const result = validStrategy.safeParse(draft.value);
    if (!result.success) {
      setNotice(result.error.issues[0].message);
      return;
    }
    saving.current = true;
    setBusy(true);
    setNotice('');
    try {
      const next = await rpc.call<StoredStrategy>('strategy/save', {
        account_id: id,
        revision: draft.revision,
        strategy: result.data,
      });
      if (drafts.get(id) === draft) drafts.delete(id);
      if (live.current) {
        setStored(next);
        setDraft({ revision: next.revision, value: next.strategy });
        setNotice('策略已保存');
      }
    } catch (e) {
      if (live.current) setNotice(err(e));
    } finally {
      saving.current = false;
      if (live.current) setBusy(false);
    }
  }
  const s = draft?.value,
    axes = s?.axes.filter((a) => a.active) ?? [],
    total = axes.reduce((n, a) => n + a.percent, 0);
  const apply = (template: Strategy) => {
    if (!s) return;
    if (
      (stored || dirty) &&
      !window.confirm('将模板应用到「' + name + '」并覆盖对应的策略字段？点击保存策略后生效。')
    )
      return;
    change(applyTemplate(s, template));
    setDialog(null);
  };
  function updateColumn(c: Column) {
    if (!s) return;
    change({
      ...s,
      columns: s.columns.some((row) => row.id === c.id)
        ? s.columns.map((row) => (row.id === c.id ? c : row))
        : [...s.columns, c],
    });
    setDialog(null);
  }
  return (
    <main className="cs-home st-page" aria-label="账号策划">
      <div className="cs-heading">
        <div>
          <h1>账号策划</h1>
          <p>为当前账号建立长期内容运营策略。</p>
        </div>
        <div className="st-actions">
          {!assistantOpen && !fromChat && <StudioButton disabled={busy} onClick={() => setAssistantOpen(true)}>
            <Icon name="sparkles" />
            展开 AI 策划{pendingProposals > 0 ? `（待确认 ${pendingProposals}）` : ''}
          </StudioButton>}
          <StudioButton disabled={!s || busy} onClick={() => setDialog('template')}>
            <Icon name="file-text" />
            使用模板
          </StudioButton>
          <StudioButton primary disabled={!dirty || busy} onClick={() => void save()}>
            <Icon name="check" />
            {busy ? '保存中…' : '保存策略'}
          </StudioButton>
        </div>
      </div>
      <PlanningTabs current="strategy" />
      <StrategyAssistantPanel
        rpc={rpc}
        accountId={id}
        accountName={name}
        accountTrack={track}
        currentStrategy={stored?.strategy ?? null}
        stage="strategy"
        open={assistantOpen || fromChat}
        targetProposalId={targetProposalId}
        focusRequest={focusRequest}
        onClose={() => {
          setAssistantOpen(Boolean(targetProposalId));
          if (fromChat) navigate({ kind: 'strategy' });
        }}
        onPendingCountChange={setPendingProposals}
        onApplied={() => {
          setVersion((n) => n + 1);
          setNotice('已应用 AI 策划草案并刷新最新账号策略');
        }}
      />
      {notice && (
        <div className="st-notice" role="status">
          {notice}
        </div>
      )}
      {!s ? (
        <div className="st-strip">
          {notice ? <StudioButton onClick={reload}>重新读取</StudioButton> : '正在读取策略…'}
        </div>
      ) : (
        <>
          <div className="st-strip">
            <Icon name="layout-template" />
            <b>
              {templateNames[s.source.template]}
              {s.source.role && ' · ' + s.source.role}
            </b>
            <span>
              {name} · {dirty ? '未保存修改' : stored ? '已保存 · v' + stored.revision : '未配置'}
            </span>
            <button type="button" disabled={busy} onClick={reload}>
              重新读取
            </button>
          </div>
          <fieldset className="st-fields" disabled={busy}>
            <div className="st-grid">
              <Card title="账号定位">
                <div className="st-position">
                  {positions.map(([key, label], i) => {
                    const props = {
                      value: s[key],
                      onChange: (e: { target: { value: string } }) =>
                        change({ ...s, [key]: e.target.value }),
                      maxLength: 3000,
                      'aria-label': label,
                      required: i < 4,
                    };
                    return (
                      <label key={key}>
                        <span>
                          {label}
                          {i < 4 && <em> *</em>}
                        </span>
                        {key === 'boundaries' || key === 'goals' ? (
                          <textarea {...props} rows={1} />
                        ) : key === 'tone' ? (
                          <>
                            <input {...props} list="st-tones" placeholder="选择或填写" />
                            <datalist id="st-tones">
                              {['通俗、严谨、克制', '专业、客观', '亲切、轻松', '简明、直接'].map((t) => (
                                <option key={t} value={t} />
                              ))}
                            </datalist>
                          </>
                        ) : (
                          <input {...props} />
                        )}
                      </label>
                    );
                  })}
                </div>
              </Card>
              <Card
                title="内容比例"
                aside={
                  <button className="st-text-btn" type="button" onClick={() => setDialog('axes')}>
                    管理主轴
                  </button>
                }
              >
                <div className="st-dist">
                  <div className="st-bar" role="img" aria-label={'内容比例合计 ' + total + '%'}>
                    {axes.map((a, i) => (
                      <i
                        key={a.id}
                        title={a.name + ' ' + a.percent + '%'}
                        style={{ flexGrow: a.percent, background: colors[i % colors.length] }}
                      />
                    ))}
                  </div>
                  {axes.length ? (
                    axes.map((a, i) => (
                      <label className="st-ratio" key={a.id}>
                        <i style={{ background: colors[i % colors.length] }} />
                        <span>{a.name}</span>
                        <b>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="1"
                            aria-label={a.name + '比例'}
                            value={a.percent}
                            onChange={(e) =>
                              change({
                                ...s,
                                axes: s.axes.map((row) =>
                                  row.id === a.id ? { ...row, percent: Number(e.target.value) } : row,
                                ),
                              })
                            }
                          />{' '}
                          %
                        </b>
                        <button
                          type="button"
                          className="st-ai-mini-btn"
                          onClick={() => {
                            setAssistantOpen(true);
                            setFocusRequest({
                              kind: 'axis',
                              id: a.id,
                              name: a.name,
                              detail: `${a.percent}%`,
                              stage: 'strategy',
                              nonce: Date.now(),
                            });
                          }}
                        >
                          AI 调整
                        </button>
                      </label>
                    ))
                  ) : (
                    <Empty icon="list">添加内容主轴，并分配比例。</Empty>
                  )}
                  <div className="st-total" data-ok={total === 100}>
                    <strong>合计：{total}%</strong>
                    <button type="button" onClick={() => setDialog('template')}>
                      <Icon name="rotate-ccw" size={12} />{' '}
                      {s.source.template === 'custom' ? '选择模板' : '恢复模板'}
                    </button>
                  </div>
                </div>
              </Card>
            </div>
            <Card
              title="栏目管理"
              aside={
                <StudioButton primary disabled={!axes.length} onClick={() => setDialog('new')}>
                  <Icon name="plus" />
                  新增栏目
                </StudioButton>
              }
            >
              {s.columns.length ? (
                <div className="st-scroll">
                  <table>
                    <thead>
                      <tr>
                        {['栏目名称', '内容方向', '所属主轴', '状态', '操作'].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {s.columns.map((c, i) => {
                        const axis = s.axes.find((a) => a.id === c.axisId);
                        return (
                          <tr key={c.id}>
                            <th scope="row">
                              <Icon name="file-text" size={12} /> {c.name}
                            </th>
                            <td>{c.direction || '—'}</td>
                            <td>
                              <span
                                className="st-tag"
                                style={
                                  axis?.active
                                    ? {
                                        backgroundColor:
                                          colors[
                                            axes.findIndex((a) => a.id === axis.id) % colors.length
                                          ] + '26',
                                      }
                                    : undefined
                                }
                              >
                                {axis?.name}
                              </span>
                            </td>
                            <td>
                              <span className="st-status" data-active={c.active}>
                                {c.active ? '启用' : '停用'}
                              </span>
                            </td>
                            <td>
                              <div className="st-row-actions">
                                <button
                                  type="button"
                                  className="st-ai-mini-btn"
                                  onClick={() => {
                                    setAssistantOpen(true);
                                    setFocusRequest({
                                      kind: 'column',
                                      id: c.id,
                                      name: c.name,
                                      detail: c.direction,
                                      stage: 'strategy',
                                      nonce: Date.now(),
                                    });
                                  }}
                                >
                                  AI 修改
                                </button>
                                <button type="button" onClick={() => setDialog(c)}>
                                  <Icon name="pen-line" size={12} />
                                  编辑
                                </button>
                                <button
                                  type="button"
                                  disabled={!c.active && !axis?.active}
                                  title={!c.active && !axis?.active ? '请先恢复所属主轴' : undefined}
                                  onClick={() =>
                                    change({
                                      ...s,
                                      columns: s.columns.map((row) =>
                                        row.id === c.id ? { ...row, active: !row.active } : row,
                                      ),
                                    })
                                  }
                                >
                                  {c.active ? '停用' : '恢复'}
                                </button>
                                <Order
                                  index={i}
                                  length={s.columns.length}
                                  name={c.name}
                                  onMove={(by) => change({ ...s, columns: move(s.columns, i, by) })}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty icon="list-checks">
                  {axes.length ? '可新增栏目并关联到主轴。' : '先配置内容主轴，再创建栏目。'}
                </Empty>
              )}
            </Card>
          </fieldset>
          {dialog === 'template' && (
            <TemplateDialog
              initial={s.source.template}
              roleName={s.source.role}
              apply={apply}
              close={() => setDialog(null)}
            />
          )}
          {dialog === 'axes' && <AxisDialog s={s} change={change} close={() => setDialog(null)} />}
          {dialog && (dialog === 'new' || typeof dialog === 'object') && (
            <ColumnDialog
              s={s}
              column={dialog === 'new' ? undefined : dialog}
              commit={updateColumn}
              close={() => setDialog(null)}
            />
          )}
        </>
      )}
    </main>
  );
}
