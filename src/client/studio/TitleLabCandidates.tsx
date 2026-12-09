import { useState } from 'react';
import { TITLE_RULES, isTitleEligible, type TitleBatch } from '@/shared/title-lab';
import { Card } from './ui';

export type TitleCandidate = TitleBatch['candidates'][number];
type Scope = 'priority' | 'roles' | 'all';
const reviewLabels = { fact: '事实', risk: '风险', fulfillment: '正文兑现' } as const;

export function reviewState(batch: TitleBatch, candidate: TitleCandidate) {
  if (candidate.eliminated) return '已淘汰';
  if (isTitleEligible(batch, candidate.id)) return '可采用';
  const review = batch.reviews[candidate.id];
  if (!review) return '待人工复核';
  return Object.entries(reviewLabels)
    .map(([key, label]) => {
      const state = review[key as keyof typeof reviewLabels];
      return state === 'passed' ? '' : label + (state === 'blocked' ? '已拦截' : '待核验');
    }).filter(Boolean).join(' · ') || '待人工复核';
}

export function CandidateMatrix({ batch, selected, choose }: {
  batch: TitleBatch; selected: string; choose(id: string): void;
}) {
  const [scope, setScope] = useState<Scope>(() => {
    const rank = batch.recommendations.findIndex(r => r.candidateId === selected);
    return rank < 0 ? 'all' : rank < 3 ? 'priority' : 'roles';
  });
  const byId = new Map(batch.candidates.map((item, index) => [item.id, { item, index }]));
  const recommended = batch.recommendations.map(r => byId.get(r.candidateId)!);
  const cards = scope === 'all' ? [...byId.values()] : scope === 'roles' ? recommended : recommended.slice(0, 3);
  function filter(value: Scope) {
    setScope(value);
    const visible = value === 'all' ? [...byId.values()] : value === 'roles' ? recommended : recommended.slice(0, 3);
    if (!visible.some(row => row.item.id === selected) && visible.length) choose(visible[0].item.id);
  }
  return <Card title="候选标题" aside={<div className="cs-filter" role="group" aria-label="候选范围">
    {([['priority', '优选 3'], ['roles', 'Top 5'], ['all', '全部 ' + batch.candidates.length]] as const)
      .map(([value, label]) => <button type="button" key={value} aria-pressed={scope === value}
        onClick={() => filter(value)}>{label}</button>)}
  </div>}>
    <div className="tl-candidates">
      {cards.map(({ item, index }) => {
        const role = batch.recommendations.find(r => r.candidateId === item.id);
        const eligible = isTitleEligible(batch, item.id);
        const state = reviewState(batch, item);
        return <button type="button" key={item.id} className="tl-candidate" aria-pressed={selected === item.id}
          onClick={() => choose(item.id)}>
          <span className="tl-candidate-meta"><span className="tl-ordinal">#{String(index + 1).padStart(2, '0')}</span>
            {role?.role || '候选池'}<strong>{batch.originalTexts[item.id] !== item.text ? '原题 ' : ''}{item.finalScore} / 100</strong></span>
          <b>{item.text}</b>
          <span className="tl-candidate-meta"><span>{item.primaryMethod}</span>
            <span className="tl-state" data-state={eligible ? 'ok' : 'wait'}>{state}</span>
            {batch.selection?.candidateId === item.id && <span className="tl-state" data-state="ok">已采用</span>}
          </span>
        </button>;
      })}
    </div>
    <p className="tl-caption">{batch.candidates.length} 个候选 · 已用 {new Set(batch.candidates.map(c => c.primaryMethod)).size} 种主方法
      {scope !== 'all' && cards.some(c => !isTitleEligible(batch, c.item.id)) && ' · 待核验用途保留原推荐位'}</p>
  </Card>;
}

export function BatchEvidence({ batch, candidate }: { batch: TitleBatch; candidate: TitleCandidate }) {
  const rules = TITLE_RULES[batch.mode];
  const pairEntry = (id: string) => batch.candidates.find(c => c.id === id)!;
  return <>
    <Card title="A/B 测试建议" aside={<small>每组只改变一个变量</small>}>
      <div className="tl-pairs">{batch.ab.map(pair => {
        const edited = [pair.a, pair.b].some(id => batch.originalTexts[id] !== pairEntry(id).text);
        const ready = !edited && isTitleEligible(batch, pair.a) && isTitleEligible(batch, pair.b);
        return <details key={pair.a + '/' + pair.b}>
          <summary>{pair.variable}<small className="tl-state" data-state={ready ? 'ok' : 'wait'}>
            {edited ? '标题已修订，需重建对照' : ready ? '可安排测试' : '待双方复核'}</small></summary>
          <dl className="tl-facts">
            <dt>标题 A</dt><dd>{pairEntry(pair.a).text}</dd>
            <dt>标题 B</dt><dd>{pairEntry(pair.b).text}</dd>
            <dt>保持一致</dt><dd>{pair.constants}</dd>
            <dt>试验假设</dt><dd>{pair.hypothesis}</dd>
          </dl>
        </details>;
      })}</div>
    </Card>
    <Card title="方法与评分" aside={<small>{batch.promptVersion}</small>}>
      <div className="tl-rules">
        <details><summary>{rules.methods.length} 种主方法</summary>
          <div className="tl-tags">{rules.methods.map(method => <span key={method}>{method}</span>)}</div>
        </details>
        <details><summary>所选标题的评分明细 · {candidate.finalScore} 分</summary>
          {batch.originalTexts[candidate.id] && batch.originalTexts[candidate.id] !== candidate.text &&
            <p>评分对应生成时的原标题「{batch.originalTexts[candidate.id]}」。</p>}
          <dl className="tl-rubric">
            {Object.entries(rules.dimensions).map(([label, max]) => <div key={label}>
              <dt>{label}</dt><dd>{candidate.scores[label]} / {max}</dd>
            </div>)}
            <div><dt>原始分</dt><dd>{candidate.rawScore}</dd></div>
            {candidate.deductions.map((d, i) => <div key={i}><dt>{d.reason}</dt><dd>−{d.points}</dd></div>)}
            <div><dt>最终分</dt><dd>{candidate.finalScore}</dd></div>
          </dl>
        </details>
      </div>
    </Card>
  </>;
}
