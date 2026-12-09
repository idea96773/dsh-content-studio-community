import { useState } from 'react';
import { evidenceParagraphs, type EvidenceClaim, type EvidenceRef, type EvidenceState } from '@/shared/medical-evidence';
import type { WewriteRpc } from '../lib/rpc';
import type { DeliveryPanelProps } from './DeliveryPage';
import { EvidenceOriginal, LocatedParagraphs } from './EvidenceOriginal';
import { paragraphFingerprint, sourceKey, useEvidenceLibrary } from './useEvidenceLibrary';
import { Card, StudioButton } from './ui';
import './medical-evidence.css';

export type EvidenceWork = { articleId: string; revision: number; sourceVersion: string; claim: EvidenceClaim };
export type EvidenceEditorProps = DeliveryPanelProps & {
  rpc: WewriteRpc; refresh: number; work?: EvidenceWork; changeWork(value?: EvidenceWork): void;
};
const labels: Record<EvidenceState['state'], string> = {
  pending: '待核对', verified: '已核对', changes: '需修改', judgment: '待人工判断', stale: '待重新核对', unavailable: '来源不可用',
};
const noClaims: EvidenceClaim[] = [];
type Picker = { id: string; replace?: number; selected?: EvidenceRef };
export function MedicalEvidence({ view, rpc, refresh, work, changeWork, busy, run }: EvidenceEditorProps) {
  const [selected, select] = useState('');
  const [picker, setPicker] = useState<Picker>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const prior = view.evidence?.sourceVersion !== view.sourceVersion ? view.evidence : undefined;
  const claims = prior ? noClaims : view.evidence?.claims ?? noClaims;
  const saved = claims.find(c => c.id === (work?.claim.id || selected)) ?? (!work ? claims[0] : undefined);
  const claim = work?.claim || saved;
  const states = view.evidenceStates ?? [];
  const state = states.find(s => s.id === claim?.id);
  const paragraphs = evidenceParagraphs(view.article.markdown);
  const conflict = !!work && (work.revision !== view.revision || work.sourceVersion !== view.sourceVersion);
  const count = claims.filter(c => states.some(s => s.id === c.id && s.state === 'verified')).length;
  const locked = busy || conflict;
  const directory = useEvidenceLibrary(rpc, view.account_id, claim?.refs ?? [], picker?.id,
    JSON.stringify([view.articleId, view.sourceVersion, view.revision, states, refresh]));
  const latest = picker?.id ? directory?.originals[sourceKey(picker.id)] : undefined;
  const chosen = picker?.selected;
  const validChoice = chosen && latest && chosen.id === latest.detail.id && chosen.version === latest.detail.version &&
    chosen.revision === latest.detail.revision && latest.paragraphs[chosen.paragraph-1];
  const noteNeeded = (claim?.refs.length ?? 0) > 1 && !claim?.note.trim();
  const verifiedRefs = !!claim?.refs.length && JSON.stringify(claim.refs) === JSON.stringify(saved?.refs) && claim.refs.every(ref => {
    const doc = directory?.originals[sourceKey(ref.id, ref.version)];
    return doc && doc.detail.latestVersion === ref.version && doc.detail.revision === ref.revision &&
      doc.fingerprints[ref.paragraph] === ref.fingerprint;
  });
  const exact = (c: EvidenceClaim) => {
    const p = paragraphs[c.paragraph - 1], q = c.quote.trim();
    return q && p && p.indexOf(q) >= 0 && p.indexOf(q) === p.lastIndexOf(q);
  };
  function begin(c: EvidenceClaim) {
    return { articleId: view.articleId, revision: view.revision, sourceVersion: view.sourceVersion, claim: c };
  }
  function edit(c: EvidenceClaim) {
    changeWork({ ...(work || begin(c)), claim: c }); setError(''); setConfirm(false);
  }
  function close() {
    changeWork(undefined); setPicker(undefined); setConfirm(false); setError('');
  }
  async function save(next: EvidenceClaim, message: string) {
    if (locked) return;
    if (!exact(next)) { setError('请选定母稿段落，并填写在该段中能唯一定位的完整原句或片段。'); return; }
    const draft = work || begin(next);
    const normalized = { ...next, quote: next.quote.trim(), note: next.note.trim() };
    changeWork({ ...draft, claim: normalized }); setPicker(undefined); setConfirm(false); setError('');
    const rows = claims.some(c => c.id === next.id) ? claims.map(c => c.id === next.id ? normalized : c) : [...claims, normalized];
    const ok = await run('delivery/saveEvidence', { claims: rows, revision: draft.revision, sourceVersion: draft.sourceVersion }, message);
    if (ok) { select(next.id); changeWork(undefined); }
  }
  function newClaim() {
    select(''); setPicker(undefined); setError(''); setConfirm(false);
    edit({ id: crypto.randomUUID(), quote: '', paragraph: 1, note: '', refs: [], decision: 'pending' });
  }
  function preview(replace?: number) {
    if (!claim) return;
    edit(claim); setPicker({ id: replace === undefined ? '' : claim.refs[replace].id, replace });
  }
  async function chooseParagraph(n: number) {
    if (!latest || !picker) return;
    const original = latest;
    const current = picker;
    setError('');
    try {
      const fingerprint = await paragraphFingerprint(original.paragraphs[n-1]);
      const ref = { id: original.detail.id, version: original.detail.version, paragraph: n, revision: original.detail.revision, fingerprint };
      setPicker(p => p === current ? { ...current, selected: ref } : p);
    } catch { setError('无法校验段落指纹，请刷新后重试。'); }
  }
  function bind() {
    if (!claim || !chosen || !validChoice || !picker) return;
    const refs = [...claim.refs];
    if (refs.some((r,i) => i !== picker.replace && r.id === chosen.id && r.version === chosen.version && r.paragraph === chosen.paragraph)) {
      setError('这条来源段落已经关联。'); return;
    }
    if (picker.replace === undefined) refs.push(chosen); else refs[picker.replace] = chosen;
    void save({ ...claim, refs, decision: 'pending' }, '已关联来源段落，请单独核对本条主张。');
  }
  function label(c: EvidenceClaim) {
    const status = states.find(s => s.id === c.id)?.state;
    return status ? labels[status] : c.refs.length ? '待核对' : '待关联';
  }
  const history = prior ?? [...(view.evidenceHistory || [])].reverse().find(h => h.snapshot.sourceVersion !== view.sourceVersion)?.snapshot;
  return <Card title="事实与来源" aside={<div className="ev-progress"><b>{count} / {claims.length} 已核对</b>
    <progress aria-label="已核对主张" max={claims.length || 1} value={count}/></div>}>
    {history && <details className="ev-history"><summary>查看旧版母稿的核验记录 · {history.sourceVersion.slice(0,8)}</summary>
      <ul>{history.claims.map(c => <li key={c.id}>第 {c.paragraph} 段 · {c.quote}（{labels[c.decision]}）
        {c.refs.map(r => <p key={sourceKey(r.id,r.version)+'/'+r.paragraph}>资料 {r.id} · v{r.version} · 第 {r.paragraph} 段</p>)}{c.note && <p>{c.note}</p>}</li>)}</ul>
    </details>}
    <div className="ev-spread"><nav aria-label="母稿主张"><h3>母稿主张</h3>
      {!claims.length && <p>当前母稿暂无已登记主张。</p>}
      {claims.map(c => <button className="ev-claim" type="button" key={c.id} aria-pressed={c.id === claim?.id} disabled={busy || !!work}
        onClick={() => { select(c.id); setError(''); setConfirm(false); setPicker(undefined); }}>
        <small>第 {c.paragraph} 段</small><b>{c.quote}</b><span>{label(c)}</span></button>)}
      <StudioButton disabled={busy || !!work || !paragraphs.length || claims.length >= 100} onClick={newClaim}>添加母稿主张</StudioButton>
    </nav>
    <div className="ev-panel">{!claim ? <p>从母稿选取需要核实的原句，再关联本账号有权查阅的资料段落。</p> : <>
      {conflict && <div role="alert" className="dl-alert">母稿或审核记录已更新。本地原句与意见保留在此，请复制需要保留的文字，再载入当前记录。
        <p>{work?.claim.quote}</p><p>{work?.claim.note}</p><StudioButton onClick={close}>载入当前记录</StudioButton></div>}
      {!saved ? <div className="dl-form">
        <label>母稿段落<select value={claim.paragraph} disabled={locked} onChange={e => edit({ ...claim, paragraph: Number(e.target.value), quote: '' })}>
          {paragraphs.map((p,i) => <option key={i} value={i+1}>第 {i+1} 段 · {p.slice(0,50)}</option>)}</select></label>
        <blockquote>{paragraphs[claim.paragraph-1]}</blockquote>
        <label>待核原句<textarea maxLength={4000} rows={2} disabled={locked} value={claim.quote} onChange={e => edit({ ...claim, quote: e.target.value })}/></label>
        <div className="dl-actions"><StudioButton primary disabled={locked || !claim.quote.trim()} onClick={() => void save(claim, '已登记母稿主张。')}>保存主张</StudioButton>
          <StudioButton disabled={busy} onClick={close}>取消</StudioButton></div>
      </div> : <>
        <div className="ev-row"><h3>母稿原句</h3><small>母稿 {view.sourceVersion.slice(0,8)} · 第 {claim.paragraph} 段</small></div>
        <blockquote>{claim.quote}</blockquote><LocatedParagraphs key={claim.id} label="定位母稿原句" paragraphs={paragraphs} paragraph={claim.paragraph} quote={claim.quote}/>
        <div className="ev-row"><h3>来源对照</h3><small>{label(saved)}</small></div>
        {state?.reason && <p className="ev-hint">{state.reason}</p>}
        {directory?.error && <p role="alert">{directory.error}</p>}
        {!claim.refs.length && <p>尚未关联依据，请在资料库中定位支持原句的段落。</p>}
        {claim.refs.map((ref,i) => <EvidenceOriginal key={[claim.id,ref.id,ref.version,ref.paragraph].join('/')} reference={ref} directory={directory}
          disabled={locked || !!picker || confirm} rebind={() => preview(i)} remove={() => {
            void save({ ...claim, refs: claim.refs.filter((_,n) => n !== i), decision: 'pending' }, '已移除引用，本条主张待核对。');
          }}/>)}
        {!picker && !confirm && <StudioButton disabled={locked || claim.refs.length >= 12} onClick={() => preview()}>关联来源段落</StudioButton>}
        {picker && <section className="ev-picker dl-form" aria-label="选择来源段落">
          <h3>{picker.replace === undefined ? '关联资料库段落' : '与最新版本对照'}</h3>
          <label>账号资料<select value={picker.id} disabled={locked || picker.replace !== undefined} onChange={e => setPicker({ id: e.target.value })}>
            <option value="">请选择资料</option>{directory?.items.map(item => <option key={item.id} value={item.id}>{item.title} · v{item.latestVersion}</option>)}</select></label>
          {latest ? <><label>来源段落<select disabled={locked} value={validChoice ? chosen.paragraph : ''} onChange={e => void chooseParagraph(Number(e.target.value))}>
            <option value="" disabled>选择 v{latest.detail.version} 的段落</option>
            {latest.paragraphs.map((p,i) => <option key={i} value={i+1}>第 {i+1} 段 · {p.slice(0,60)}</option>)}</select></label>
            {validChoice && <div className="ev-context"><b>v{chosen.version} · 第 {chosen.paragraph} 段</b><p><mark>{latest.paragraphs[chosen.paragraph-1]}</mark></p>
              <LocatedParagraphs label={'打开新版原件第 ' + chosen.paragraph + ' 段'} paragraphs={latest.paragraphs} paragraph={chosen.paragraph} quote={latest.paragraphs[chosen.paragraph-1]}/></div>}
          </> : picker.id && <p>{directory ? '当前无法查阅该原件，请重新选择。' : '正在核实资料权限…'}</p>}
          <div className="dl-actions"><StudioButton primary disabled={locked || !validChoice} onClick={bind}>{picker.replace === undefined ? '确认关联此段' : '确认采用此段'}</StudioButton>
            <StudioButton disabled={busy} onClick={() => { setPicker(undefined); if (work?.claim === saved) close(); }}>取消</StudioButton></div>
        </section>}
        {!picker && <div className="dl-form"><label>核对意见<textarea rows={2} maxLength={4000} disabled={locked || confirm}
          value={claim.note} onChange={e => edit({ ...claim, note: e.target.value })}/></label>
          {noteNeeded && <small>有多处引用，请说明各来源的适用范围及是否一致。</small>}
          {confirm ? <div className="ev-picker"><h3>确认这些来源支持母稿原句？</h3><p>{claim.quote}</p><div className="dl-actions">
            <StudioButton primary disabled={locked || !verifiedRefs || noteNeeded} onClick={() => void save({ ...claim, decision: 'verified' }, '已记录本条核对结果。')}>确认并记录</StudioButton>
            <StudioButton disabled={busy} onClick={() => { setConfirm(false); if (work?.claim === saved) close(); }}>取消</StudioButton>
          </div></div> : <div className="dl-actions">
            <StudioButton primary disabled={locked || !verifiedRefs || noteNeeded} onClick={() => { edit(claim); setConfirm(true); }}>核对这一条</StudioButton>
            <StudioButton disabled={locked || !claim.note.trim()} onClick={() => void save({ ...claim, decision: 'changes' }, '已登记修改意见。')}>退回修改</StudioButton>
            <StudioButton disabled={locked || !claim.note.trim()} onClick={() => void save({ ...claim, decision: 'judgment' }, '已登记待人工判断事项。')}>待人工判断</StudioButton>
            {work && !conflict && <><StudioButton disabled={locked} onClick={() => void save({ ...claim, decision: 'pending' }, '已保存待核记录。')}>保存待核记录</StudioButton>
              <StudioButton disabled={busy} onClick={close}>取消编辑</StudioButton></>}
          </div>}
        </div>}
      </>}
      {error && <p role="alert" className="dl-alert">{error}</p>}
    </>}</div></div>
    <details className="ev-gate"><summary>查看签核条件</summary>
      <ul>{!claims.length && <li>含医学主张的母稿需要登记并核对结构化来源。</li>}
        {claims.map(c => <li key={c.id}>{c.quote} · {label(c)}</li>)}
        <li>完成质量核对、医学边界确认及具名人工签核。</li></ul></details>
  </Card>;
}
