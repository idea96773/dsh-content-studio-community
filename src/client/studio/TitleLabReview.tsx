import { useId, useState, type FormEvent } from 'react';
import { isTitleEligible, type TitleBatch, type TitleReview } from '@/shared/title-lab';
import { Icon } from '../components/Icon';
import { Card, StudioButton, StudioModal } from './ui';
import { reviewState, type TitleCandidate } from './TitleLabCandidates';

const gates = [
  { key: 'fact', label: '核对事实', hint: '数字、对象与原始资料一致' },
  { key: 'risk', label: '检查风险', hint: '核对适用人群、因果和疗效措辞' },
  { key: 'fulfillment', label: '正文兑现', hint: '正文能回答标题承诺的问题' },
] as const;
const statuses = { pending: '待核验', passed: '通过', blocked: '拦截' } as const;
type Decision = 'review' | 'edit' | 'adopt';

export function TitleLabReview({ batch, candidate, locked, busy, error, save }: {
  batch: TitleBatch;
  candidate: TitleCandidate;
  locked: boolean;
  busy: boolean;
  error: string;
  save(candidateId: string, action: { review: TitleReview } | { text: string } | { reason: string }): Promise<boolean>;
}) {
  const formId = useId();
  const stored = batch.reviews[candidate.id];
  const [action, setAction] = useState<Decision | null>(null);
  const [review, setReview] = useState<TitleReview>({
    fact: stored?.fact ?? 'pending', risk: stored?.risk ?? 'pending', fulfillment: stored?.fulfillment ?? 'pending',
    evidence: stored?.evidence ?? '', bodyLocation: stored?.bodyLocation || candidate.bodyLocation,
    bodyAnswer: stored?.bodyAnswer || candidate.bodyAnswer, bodyExcerpt: stored?.bodyExcerpt ?? '', reason: stored?.reason ?? '',
  });
  const [text, setText] = useState(candidate.text);
  const [reason, setReason] = useState('');
  const rec = batch.recommendations.find(r => r.candidateId === candidate.id);
  const adopted = batch.selection?.candidateId === candidate.id;
  const eligible = isTitleEligible(batch, candidate.id);
  const passed = gates.filter(g => stored?.[g.key] === 'passed').length;
  const confirmReview = !!review.reason.trim() && (review.fact !== 'passed' || !!review.evidence.trim()) &&
    (review.fulfillment !== 'passed' || !!(review.bodyLocation.trim() && review.bodyAnswer.trim() &&
      (batch.input.kind === 'article' || review.bodyExcerpt?.trim())));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || locked) return;
    if (action === 'review' && confirmReview && await save(candidate.id, { review })) setAction(null);
    if (action === 'edit' && text.trim() && text.trim() !== candidate.text && await save(candidate.id, { text: text.trim() })) setAction(null);
    if (action === 'adopt' && eligible && reason.trim() && await save(candidate.id, { reason: reason.trim() })) setAction(null);
  }
  return <div className="tl-review">
    <Card title="标题复核" aside={<span className="tl-chip">{rec?.role || candidate.primaryMethod}</span>}>
      <div className="tl-review-content">
        <h3>{candidate.text}</h3>
        <p>{rec?.reason || candidate.hook}</p>
        <div className="tl-promise"><b>标题承诺</b>{candidate.promise}
          <small>{stored?.bodyLocation || candidate.bodyLocation || '待补正文位置'} · {stored?.bodyAnswer || candidate.bodyAnswer || '待核对正文回答'}</small>
        </div>
        <div className="tl-gates">{gates.map(g => {
          const value = stored?.[g.key] ?? 'pending';
          return <div key={g.key}><Icon name={value === 'passed' ? 'circle-check' : value === 'blocked' ? 'shield-alert' : 'clock'} />
            <b>{g.label}</b><span>{g.hint}</span><small data-status={value}>{statuses[value]}</small></div>;
        })}</div>
        <details className="tl-detail"><summary>证据、风险与推荐依据</summary>
          <dl className="tl-facts">
            <dt>点击钩子</dt><dd>{candidate.hook}</dd>
            <dt>主方法</dt><dd>{[candidate.primaryMethod, candidate.secondaryMethod].filter(Boolean).join(' · ')}</dd>
            {candidate.formulaCard && <><dt>公式卡</dt><dd>{candidate.formulaCard}</dd></>}
            {candidate.rewriteGroup && <><dt>改写组</dt><dd>{candidate.rewriteGroup}</dd></>}
            <dt>风险理由</dt><dd>{({ low: '低', medium: '中', high: '高' } as const)[candidate.riskLevel]}风险 · {candidate.risk || '未标记具体风险'}</dd>
            <dt>事实证据</dt><dd>{stored?.evidence || '待补材料'}</dd>
            {stored?.bodyExcerpt && <><dt>正文原句</dt><dd>{stored.bodyExcerpt}</dd></>}
            <dt>审阅理由</dt><dd>{stored?.reason || '尚未记录'}</dd>
            {rec && <><dt>主要得分项</dt><dd>{rec.strength}</dd><dt>扣分项</dt><dd>{rec.weakness}</dd></>}
          </dl>
        </details>
        {adopted && batch.selection && <div className="tl-decision"><Icon name="circle-check"/>
          <div><b>已记录采用</b><p>{batch.selection.reason}</p><small>{new Date(batch.selection.reviewedAt).toLocaleString('zh-CN')}</small></div>
        </div>}
        <div className="tl-actions"><small>{passed} / 3 项通过 · {reviewState(batch, candidate)}</small>
          <StudioButton disabled={locked || busy} onClick={() => setAction('edit')}>改题</StudioButton>
          <StudioButton disabled={locked || busy} onClick={() => setAction('review')}>填写复核</StudioButton>
          <StudioButton primary disabled={locked || busy || !eligible || adopted} onClick={() => setAction('adopt')}>
            {adopted ? '已采用' : '采用标题'}</StudioButton>
        </div>
      </div>
    </Card>
    {action && <StudioModal open title={action === 'review' ? '医疗事实与正文复核' : action === 'edit' ? '修订候选标题' : '记录标题采用决定'}
      closeLabel="关闭" onClose={() => { if (!busy) setAction(null); }}
      footer={<>
        <StudioButton disabled={busy} onClick={() => setAction(null)}>取消</StudioButton>
        <StudioButton primary type="submit" form={formId} disabled={busy || locked || (action === 'review' ? !confirmReview :
          action === 'edit' ? !text.trim() || text.trim() === candidate.text : !reason.trim() || !eligible)}>
          {busy ? '正在保存…' : action === 'review' ? '保存复核' : action === 'edit' ? '保存修订' : '确认采用'}
        </StudioButton>
      </>}
    >
      <form id={formId} className="tl-form tl-modal" onSubmit={e => void submit(e)}>
        <p>{candidate.text}</p>
        <fieldset disabled={busy}><legend className="ww-sr-only">人工审阅</legend>
          {action === 'review' && <>
            <div className="tl-gate-inputs">{gates.map(g => <label key={g.key}>{g.label}
              <select value={review[g.key]} onChange={e => setReview({ ...review, [g.key]: e.target.value })}>
                {Object.entries(statuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select></label>)}</div>
            <label>事实证据<textarea rows={2} value={review.evidence} required={review.fact === 'passed'}
              placeholder="注明来源、页码或公开条目，以及对应事实。"
              onChange={e => setReview({ ...review, evidence: e.target.value })}/></label>
            <label>正文兑现位置<input value={review.bodyLocation} required={review.fulfillment === 'passed'}
              placeholder="小标题、章节或段落" onChange={e => setReview({ ...review, bodyLocation: e.target.value })}/></label>
            <label>该段回答的问题<input value={review.bodyAnswer} required={review.fulfillment === 'passed'}
              onChange={e => setReview({ ...review, bodyAnswer: e.target.value })}/></label>
            <label>正文原句<textarea rows={2} value={review.bodyExcerpt ?? ''} placeholder="摘录实际能兑现标题承诺的正文。"
              required={review.fulfillment === 'passed' && batch.input.kind !== 'article'}
              onChange={e => setReview({ ...review, bodyExcerpt: e.target.value })}/></label>
            <label>审阅理由<textarea required rows={2} value={review.reason}
              placeholder="记录风险触发词、判断依据或尚需补充的材料。"
              onChange={e => setReview({ ...review, reason: e.target.value })}/></label>
          </>}
          {action === 'edit' && <><label>修订标题<textarea rows={3} value={text} required onChange={e => setText(e.target.value)}/></label>
            <small>保存后保留原版本，修订标题需重新核验三项内容。</small></>}
          {action === 'adopt' && <><label>采用理由<textarea required rows={3} value={reason}
            onChange={e => setReason(e.target.value)} placeholder="说明选择此标题的用途和依据。"/></label>
            <small>此决定将保存在当前账号的标题实验记录中。</small></>}
        </fieldset>
        {error && <div role="alert" className="tl-error">{error}</div>}
      </form>
    </StudioModal>}
  </div>;
}
