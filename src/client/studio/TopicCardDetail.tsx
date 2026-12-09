import type { TopicCard } from '@/shared/topic-center';
import { Icon } from '../components/Icon';
import { categories, origins, type TopicAction } from './TopicDraft';
import { StudioButton } from './ui';

export function TopicBadge({ card }: { card: TopicCard }) {
  let label = '待核对', warn = false;
  if (card.refs.some(source => source.status !== 'current')) { label = '来源待复核'; warn = true; }
  else if (card.stage === 'queue' && card.usable) label = '已确认';
  else if (card.stage === 'queue') { label = '需要重新核对'; warn = true; }
  else if (card.fields.medical && !card.refs.some(source => source.category === 'evidence')) { label = '待补医学证据'; warn = true; }
  else if (!card.refs.some(source => source.category !== 'peer')) { label = '待补依据'; warn = true; }
  return <span className="tc-badge" data-warn={warn}>{label}</span>;
}

export function TopicCardDetail({ card, column, open, write, compose }: { card: TopicCard; column: string; write?():void; compose?():void; open(action: TopicAction): void }) {
  const { fields, review, related } = card;
  return <>
    <div className="tc-meta"><small>选题卡 · {origins[fields.origin]}</small><TopicBadge card={card}/></div>
    <h2>{fields.title || '选题名称待重新核对'}</h2>
    <div className="tc-angle"><small>文章切入角度</small><p>{fields.angle || '待填写'}</p></div>
    <dl className="tc-facts"><dt>目标读者</dt><dd>{fields.readers || '待填写'}</dd>
      <dt>栏目 / 形式</dt><dd>{column} / {fields.format || '形式待定'}</dd></dl>
    <h3>来源与依据</h3>
    {card.refs.map(source => <details key={source.ref.id} className="tc-ref">
      <summary><small>{categories[source.category]}</small>{source.status === 'current' ? source.title : source.status === 'restricted' ? '来源使用受限' : '来源版本待复核'}</summary>
      {source.status === 'current' ? <>
        <p>{[source.sourceName, source.relativePath, '正文 v' + source.ref.version, source.ref.paragraph && '第 ' + source.ref.paragraph + ' 段'].filter(Boolean).join(' · ')}</p>
        {source.question && <p>读者问题　{source.question}</p>}{source.excerpt && <blockquote>{source.excerpt}</blockquote>}
      </> : <p>{source.status === 'restricted' ? '本机使用未获授权。恢复授权后请重新核对。' : '资料或研究笔记已更新。请在编辑选题时重新核对来源。'}</p>}
    </details>)}
    {!card.refs.length && <p className="tc-muted">尚未关联资料，可在编辑选题时补充。</p>}
    <h3>{review && card.stage === 'pool' ? '上次入队核对' : '入队核对'}</h3>
    <div className="tc-verdict">
      <div><small>证据充分度</small><strong>{review ? card.stage === 'pool' ? '上次核对的依据' : '编辑已核对' :
        fields.medical && !card.refs.some(source => source.category === 'evidence' && source.status === 'current') ? '待补医学证据' : '待核对写作依据'}</strong>
        {review?.evidence || '按文章实际要回答的问题判断。'}</div>
      <div><small>重复风险</small><strong>{review ? card.stage === 'pool' ? '上次记录的差异' : '已记录选题差异' : related.length ? '有 ' + related.length + ' 个相关选题' : '待编辑核对'}</strong>
        {review?.difference || '同名或共用来源时提示比对。'}</div>
    </div>
    {related.length > 0 && <details className="tc-ref"><summary>对照相关选题（{related.length}）</summary>
      {related.map(other => <p key={other.id}>{other.sameName ? '同名选题' : '共用来源'} · {other.title || '选题名称待重新核对'} · {other.angle || '角度待填写'}</p>)}</details>}
    {review && <p className="tc-muted">上次确认于 <time dateTime={review.confirmedAt}>{new Date(review.confirmedAt).toLocaleString('zh-CN')}</time></p>}
    {card.stage === 'queue' && !card.usable && <div className="tc-warning">
      {card.problems.map(problem => <p key={problem}>{problem}</p>)}<p>此卡需重新核对，可撤回选题池修改。</p>
    </div>}
    <footer className="tc-foot-actions">{card.stage === 'queue' ? <>
      <div className="tc-actions">
        {compose && <StudioButton primary onClick={compose}>带入工作台生成标题 →</StudioButton>}
        {card.usable && write && <StudioButton onClick={write}>整理写作任务书</StudioButton>}
      </div>
      <StudioButton onClick={() => open('withdraw')}>撤回选题池</StudioButton>
    </> : <>
      <div className="tc-actions">
        <StudioButton onClick={() => open('edit')}><Icon name="pen-line" size={16}/>编辑选题</StudioButton>
        {compose && <StudioButton onClick={compose}>带入工作台生成标题 →</StudioButton>}
      </div>
      <StudioButton primary onClick={() => open('review')}>核对并入队</StudioButton>
    </>}</footer>
  </>;
}
