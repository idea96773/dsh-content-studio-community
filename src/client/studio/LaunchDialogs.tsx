import { useId, useEffect, useRef, useState } from 'react';
import { buildLaunchTemplate, inferMatrixRole, LAUNCH_TEMPLATES, MATRIX_ROLES } from '@/shared/launch-templates';
import type { LaunchArticle, LaunchBook, LaunchPlan, StoredLaunchPlan } from '@/shared/launch-plan';
import type { StoredStrategy, Strategy } from '@/shared/strategy';
import type { WewriteRpc } from '../lib/rpc';
import { StudioButton, StudioModal } from './ui';
import { messageOf } from './useLaunchEditor';

export const statusLabels = { draft: '草案', confirmed: '已确认', archived: '已归档' };
const articleFields = [
  ['title', '暂定选题'], ['readers', '目标读者'], ['angle', '切入角度'], ['objective', '文章目标'],
  ['evidence', '所需资料或证据'], ['format', '建议内容形式'],
] as const;
function articleDetails(row: LaunchArticle, strategy: Strategy) {
  return [
    ['主轴', strategy.axes.find(a => a.id === row.axisId)?.name ?? row.axisId],
    ['栏目', strategy.columns.find(c => c.id === row.columnId)?.name ?? row.columnId],
    ...articleFields.slice(1).map(([key, label]) => [label, row[key]]),
    ['阶段', row.stage], ['状态', row.status === 'ready' ? '已就绪' : '待准备'],
  ];
}
function PreviewDetails({ plan, strategy }: { plan: LaunchPlan; strategy: Strategy }) {
  return <section className="st-template-preview lp-preview">
    <strong>{plan.cycleDays} 天 · {plan.articles.length} 篇文章</strong>
    <small>{plan.startDate} 开始 · 目标 {plan.articleCount} 篇 · 每周 {plan.weeklyFrequency} 篇</small>
    <p>{plan.goal}</p>
    <small>{plan.stages.join(' / ')}</small><p>{plan.instructions}</p>
    <ol>{plan.articles.map(row => <li key={row.id}><details><summary>{row.title || '待填写选题'}</summary>
      <dl>{articleDetails(row, strategy).map(([key, value]) =>
        <div key={key}><dt>{key}</dt><dd>{value || '—'}</dd></div>
      )}</dl></details></li>)}</ol>
  </section>;
}

export function PlanGenerator({ mode, rpc, accountId, revision, strategy, plan, apply, close }: {
  mode: 'template' | 'ai'; rpc: WewriteRpc; accountId: string; revision: number; strategy: StoredStrategy;
  plan: LaunchPlan; apply(plan: LaunchPlan): void; close(): void;
}) {
  const [template, setTemplate] = useState<'single' | 'matrix'>(
    plan.source.template === 'matrix' || strategy.strategy.source.template === 'matrix' ? 'matrix' : 'single'
  );
  const [role, setRole] = useState(() => inferMatrixRole(strategy.strategy));
  const [preview, setPreview] = useState<LaunchPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const live = useRef(false);
  const pending = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function generate() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const { cycleDays, startDate, articleCount, weeklyFrequency } = plan;
      const options = { cycleDays, startDate, articleCount, weeklyFrequency };
      const next = mode === 'ai' ? await rpc.call<LaunchPlan>('launch/generate', {
        account_id: accountId, revision, strategyRevision: strategy.revision, template, ...options,
        ...(template === 'matrix' ? { role } : {}),
      }) : buildLaunchTemplate(template, strategy.strategy, options, role);
      if (live.current) setPreview(next);
    } catch (error) {
      if (live.current) setNotice(messageOf(error));
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  }
  const meta = LAUNCH_TEMPLATES[template];
  return <StudioModal open title={mode === 'ai' ? 'AI 生成计划' : '运营模板'} onClose={close} closeLabel="关闭"
    footer={<>
      <StudioButton onClick={close}>取消</StudioButton>
      {preview ? <StudioButton primary onClick={() => apply(preview)}>应用到草案</StudioButton> :
        <StudioButton primary disabled={busy} onClick={() => void generate()}>
          {busy ? '正在生成…' : mode === 'ai' ? '生成预览' : '预览模板'}
        </StudioButton>}
    </>}
  >
    <div className="st-dialog">
      <label>运营模板<select value={template} disabled={busy} onChange={e => {
        setTemplate(e.target.value as typeof template); setPreview(null); setNotice('');
      }}>{(['single', 'matrix'] as const).map(k => <option value={k} key={k}>{LAUNCH_TEMPLATES[k].label}</option>)}</select></label>
      {template === 'matrix' && <label>当前账号分工<select disabled={busy} value={role} onChange={e => {
        setRole(e.target.value as typeof role); setPreview(null); setNotice('');
      }}>{MATRIX_ROLES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>}
      <div className="st-template-preview"><strong>{meta.label}</strong><small>{meta.version} · {meta.scope}</small>
        <p>{plan.startDate} 起 · {plan.cycleDays} 天 · {plan.articleCount} 篇 · 每周 {plan.weeklyFrequency} 篇</p></div>
      {notice && <p role="alert" className="st-notice">{notice}</p>}
      {preview && <><PreviewDetails plan={preview} strategy={strategy.strategy} />
        <small>应用后将替换编辑区中的计划与文章列表。保存草案后会建立一个版本。</small></>}
    </div>
  </StudioModal>;
}

export function ArticleEditor({ original, strategy, stages, commit, close }: {
  original?: LaunchArticle; strategy: Strategy; stages: string[]; commit(row: LaunchArticle): void; close(): void;
}) {
  const formId = useId();
  const axes = strategy.axes.filter(a => a.active);
  const [row, setRow] = useState<LaunchArticle>(() => {
    const axisId = axes.find(a => strategy.columns.some(c => c.active && c.axisId === a.id))?.id ?? '';
    return original ?? {
      id: crypto.randomUUID(), title: '', axisId, columnId: strategy.columns.find(c => c.active && c.axisId === axisId)?.id ?? '',
      readers: strategy.readers, angle: '', objective: '', evidence: '', format: '', stage: stages.find(Boolean) ?? '', status: 'planned',
    };
  });
  const columns = strategy.columns.filter(c => c.active && c.axisId === row.axisId);
  function setAxis(axisId: string) {
    setRow({ ...row, axisId, columnId: strategy.columns.find(c => c.active && c.axisId === axisId)?.id ?? '' });
  }
  return <StudioModal open title={original ? '编辑计划文章' : '添加计划文章'} onClose={close} closeLabel="关闭"
    footer={<>
      <StudioButton onClick={close}>取消</StudioButton>
      <StudioButton primary type="submit" form={formId} disabled={!row.title.trim()}>保留文章修改</StudioButton>
    </>}
  >
    <form id={formId} className="st-dialog" onSubmit={e => { e.preventDefault(); commit({ ...row, title: row.title.trim() }); }}>
      <label>暂定选题<input autoFocus required maxLength={300} value={row.title} onChange={e => setRow({ ...row, title: e.target.value })} /></label>
      <div className="lp-pair">
        <label>所属主轴<select value={row.axisId} onChange={e => setAxis(e.target.value)}>
          <option value="">待选择</option>{row.axisId && !axes.some(a => a.id === row.axisId) && <option value={row.axisId}>原主轴已停用</option>}
          {axes.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label>所属栏目<select value={row.columnId} onChange={e => setRow({ ...row, columnId: e.target.value })}>
          <option value="">待选择</option>{row.columnId && !columns.some(c => c.id === row.columnId) && <option value={row.columnId}>原栏目已停用或调整</option>}
          {columns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      {articleFields.slice(1).map(([key, label]) => <label key={key}>{label}
        <textarea rows={2} maxLength={2000} value={row[key]} onChange={e => setRow({ ...row, [key]: e.target.value })} />
      </label>)}
      <div className="lp-pair"><label>起号阶段<select value={row.stage} onChange={e => setRow({ ...row, stage: e.target.value })}>
        <option value="">待选择</option>{Array.from(new Set([row.stage, ...stages].filter(Boolean))).map(s => <option key={s}>{s}</option>)}
      </select></label>
      <label>计划状态<select value={row.status} onChange={e => setRow({ ...row, status: e.target.value as LaunchArticle['status'] })}>
        <option value="planned">待准备</option><option value="ready">已就绪</option>
      </select></label></div>
    </form>
  </StudioModal>;
}

export function PlanHistory({ book, strategy, close }: { book: LaunchBook; strategy: Strategy; close(): void }) {
  const versions = [...book.history, ...(book.current ? [book.current] : [])].sort((a, b) => b.revision - a.revision);
  const [selected, setSelected] = useState<StoredLaunchPlan | undefined>(versions[0]);
  return <StudioModal open title="计划版本记录" onClose={close} closeLabel="关闭"
    footer={<>
      <StudioButton onClick={close}>关闭记录</StudioButton>
    </>}
  ><div className="st-dialog">
    <label>选择版本<select value={selected?.revision ?? ''} onChange={e => setSelected(versions.find(v => v.revision === Number(e.target.value)))}>
      {versions.map(v => <option key={v.revision} value={v.revision}>v{v.revision} · {statusLabels[v.status]} · {new Date(v.updatedAt).toLocaleString('zh-CN')}</option>)}
    </select></label>
    {selected && <><small>策略 v{selected.strategyRevision} · {selected.plan.source.template === 'manual' ? '手动创建' :
      LAUNCH_TEMPLATES[selected.plan.source.template].label} · {selected.plan.source.version}</small>
      <PreviewDetails plan={selected.plan} strategy={strategy} /></>}
  </div></StudioModal>;
}
