import { reviewChecks, type ReviewFields } from '@/shared/delivery';
import { Card, StudioButton } from './ui';
import { MedicalEvidence, type EvidenceEditorProps } from './MedicalEvidence';

export type ReviewWork = { articleId: string; revision: number; sourceVersion: string; fields: ReviewFields };
function emptyReview(): ReviewFields {
  return {
    decision: 'approved', reviewer: '', medicalSigned: false,
    checks: { title: false, evidence: false, privacy: false, originality: false },
    claims: [{ claim: '', source: '' }], note: '',
  };
}
export function DeliveryReview(props: EvidenceEditorProps & {
  reviewWork?: ReviewWork;
  changeReview(value?: ReviewWork): void;
  openLayout?: (id: string) => void;
  openOriginal?: (id: string) => void;
}) {
  const { view, busy, run, work, reviewWork, changeReview, openLayout, openOriginal } = props;
  const fields = reviewWork?.fields ?? emptyReview();
  const conflict = !!reviewWork && (reviewWork.sourceVersion !== view.sourceVersion || reviewWork.revision !== view.revision);
  const current = { articleId: view.articleId, sourceVersion: view.sourceVersion, revision: view.revision };
  const latest = view.reviews.at(-1);
  const decisionNames = { approved: '通过', changes: '需修改', judgment: '待人工判断' };
  function update<K extends keyof ReviewFields>(key: K, value: ReviewFields[K]) {
    changeReview({ ...(reviewWork || current), fields: { ...fields, [key]: value } });
  }
  const currentEvidence = view.evidence?.sourceVersion === view.sourceVersion ? view.evidence.claims : [];
  const unresolved = currentEvidence.some(c => !view.evidenceStates?.some(s => s.id === c.id && s.state === 'verified'));
  const versionNumber = view.statusSummary?.versionNumber ?? 1;
  return <div className="dl-stack">
    {view.approved && (
      <div className="dl-approved-banner" data-testid="dl-approved-next-step" role="status">
        <div>
          <strong>母稿 v{versionNumber} 已完成人工签核</strong>
          <small>已满足正式公众号排版、HTML 导出与配图包下载条件；正文再次修改后将自动要求重新签核。</small>
        </div>
        <div className="dl-actions">
          {openOriginal && <StudioButton onClick={() => openOriginal(view.article.id)}>返回编辑原稿</StudioButton>}
          {openLayout && <StudioButton primary onClick={() => openLayout(view.article.id)}>进入公众号排版</StudioButton>}
        </div>
      </div>
    )}
    <MedicalEvidence {...props}/><div className="dl-columns"><div className="dl-stack">
    <Card title="母稿原文" aside={<small>v{versionNumber} · 指纹 {view.sourceVersion.slice(0, 8)}</small>}>
      <h3 className="dl-article-title">{view.article.title}</h3>
      {view.article.digest && <p className="dl-digest">{view.article.digest}</p>}
      <div className="dl-body" tabIndex={0} aria-label="母稿全文">{view.article.markdown || '正文为空'}</div>
    </Card>
    <Card title="需核对的原文" aside={<small>本地规则抽取</small>}>
      {view.findings.length ? <ul className="dl-log">{view.findings.map((f, i) => <li key={i}><b>{f.label}</b><p>{f.excerpt}</p></li>)}</ul>
        : <p>未命中预设表达。请结合全文核对事实与引用。</p>}
    </Card>
    {latest && <Card title="签核记录"><ul className="dl-log">{[...view.reviews].reverse().map((r, i) =>
      <li key={i}><b>{decisionNames[r.decision]} · {r.reviewer}</b><small>{new Date(r.signedAt).toLocaleString()} · {r.sourceVersion.slice(0,8)}</small>
        {r.note && <p>{r.note}</p>}
        {r.evidence?.claims.map(c => <p key={c.id}>{c.quote}<br/>已登记 {c.refs.length} 处来源 · 第 {c.paragraph} 段</p>)}
        {r.claims.map((claim, index) => <p key={index}>{claim.claim}<br/>依据 · {claim.source}</p>)}</li>)}</ul></Card>}
  </div><Card title="人工质量审核">
    <form className="dl-form" onSubmit={async e => { e.preventDefault();
      if (busy || conflict || (fields.decision === 'approved' && (work || unresolved))) return;
      const { revision, sourceVersion } = reviewWork || current;
      if (await run('delivery/review', { revision, sourceVersion, fields: { ...fields, claims: fields.claims.filter(c => c.claim.trim() || c.source.trim()) } }, '已登记本版母稿的审核结论。')) changeReview(undefined);
    }}>
      {conflict && <div role="alert" className="dl-alert">填写审核表期间记录已更新，原有签核已暂停。载入当前记录后请重新勾选核对项并签名，已填写的审核意见会保留。
        <p><StudioButton disabled={busy} onClick={() => changeReview({ ...current, fields: { ...emptyReview(), note: fields.note, decision: fields.decision } })}>重新核对签核表</StudioButton></p></div>}
      {view.reviewState === 'stale' && <p className="dl-alert">母稿或依据已更新，请重新核对并签名。</p>}
      <fieldset disabled={busy}><legend>质量核对</legend>
        {(Object.keys(reviewChecks) as (keyof typeof reviewChecks)[]).map(key => <label className="dl-check" key={key}>
          <input type="checkbox" checked={fields.checks[key]} onChange={e => update('checks', { ...fields.checks, [key]: e.target.checked })}/>{reviewChecks[key]}</label>)}
      </fieldset>
      <details open={!currentEvidence.length}><summary>补充手填依据与位置</summary><fieldset disabled={busy}><legend>手填依据</legend>
        {fields.claims.map((claim, i) => <div className="dl-claim" key={i}>
          <label>待核事实 {i+1}<input value={claim.claim} maxLength={4000} placeholder="文中哪一项事实或判断需要依据"
            onChange={e => update('claims', fields.claims.map((c, n) => n === i ? {...c, claim: e.target.value} : c))}/></label>
          <label>依据与位置 {i+1}<input value={claim.source} maxLength={4000} placeholder="原始文献、链接、页码或材料位置"
            onChange={e => update('claims', fields.claims.map((c, n) => n === i ? {...c, source: e.target.value} : c))}/></label>
          {fields.claims.length > 1 && <StudioButton onClick={() => update('claims', fields.claims.filter((_, n) => n !== i))}>移除此项</StudioButton>}
        </div>)}
        <StudioButton disabled={fields.claims.length >= 100} onClick={() => update('claims', [...fields.claims, {claim: '', source: ''}])}>＋ 添加核验项</StudioButton>
      </fieldset></details>
      <label className="dl-check"><input type="checkbox" checked={fields.medicalSigned}
        onChange={e => update('medicalSigned', e.target.checked)}/>我已判断本稿是否涉及医学主张，并核对相关表述的适用人群与证据边界</label>
      <div className="dl-pair"><label>审核结论<select value={fields.decision} onChange={e => update('decision', e.target.value as ReviewFields['decision'])}>
        {Object.entries(decisionNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label>签核人<input required maxLength={200} value={fields.reviewer} onChange={e => update('reviewer', e.target.value)}/></label></div>
      <label>审核意见<textarea rows={2} required={fields.decision !== 'approved'} value={fields.note} maxLength={4000} onChange={e => update('note', e.target.value)}/></label>
      {fields.decision === 'approved' && (work || unresolved) && <p className="ev-hint">请先保存编辑，并完成每条主张的来源核对。</p>}
      <button className="cs-button cs-primary" type="submit" disabled={busy || conflict || (fields.decision === 'approved' && (!!work || unresolved))}>登记审核结论</button>
    </form>
  </Card></div></div>;
}
