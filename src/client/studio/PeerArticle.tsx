import { useState } from 'react';
import type { PeerDetail, PeerSnapshot, PeerStatus } from '@/shared/peer-research';
import { Icon } from '../components/Icon';
import { StudioButton } from './ui';
import { statusLabels, type EditKind } from './PeerDraft';

export function PeerBadge({ status }: { status: PeerStatus }) {
  return <span className="pr-status" data-status={status}>{statusLabels[status]}</span>;
}

export function PeerPassage({ snapshot, paragraph, select }: {
  snapshot: PeerSnapshot; paragraph: number; select(number: number): void;
}) {
  const passage = snapshot.paragraphs.find(p => p.number === paragraph);
  return <div className="pr-passage">
    <small>{snapshot.sourceName} · {snapshot.relativePath} · v{snapshot.version} · {snapshot.imageCount} 张随文图片</small>
    {snapshot.paragraphs.length > 0 && <label>来源段落
      {snapshot.paragraphs.length > 120 ? <input aria-label="来源段落" type="number" min={1} max={snapshot.paragraphs.length}
        value={paragraph || ''} onChange={e => select(Number(e.target.value))}/> : <select aria-label="来源段落" value={passage?.number ?? ''} onChange={e => select(Number(e.target.value))}>
        {!passage && <option value="">请选择新版段落</option>}
        {snapshot.paragraphs.map(p => <option key={p.number} value={p.number}>第 {p.number} 段</option>)}
      </select>} <small>共 {snapshot.paragraphs.length} 段</small></label>}
    <blockquote>{passage?.text ?? (snapshot.paragraphs.length ? '选择段落后可核对原文。' : '当前版本没有可引用的段落。')}</blockquote>
  </div>;
}

export function PeerArticle({ detail, edit }: { detail: PeerDetail; edit(kind: EditKind): void }) {
  const { note, source, anchor, current, status } = detail;
  const [paragraph, setParagraph] = useState(anchor?.version === detail.version ? anchor.paragraph : 1);
  return <>
    <div className="pr-split"><small>文章研究笔记</small><PeerBadge status={status}/></div>
    <h2>{detail.title}</h2>
    <div className="pr-meta">{source?.publisher || '来源待补'}<i>/</i>{source?.date || '发布日期待补'}
      <i>/</i>资料 v{detail.version}
      {status !== 'restricted' && <button type="button" className="pr-link" onClick={() => edit('source')}>核对来源</button>}
    </div>
    {status === 'restricted' ? <p className="pr-warning">本机使用未授权。恢复授权后可查看片段、研究笔记和话题归类。</p> : <>
      {status === 'stale' && <p className="pr-warning">原笔记对应 v{anchor?.version}，当前资料为 v{detail.version}。请核对新版段落后更新笔记。</p>}
      {note ? <>
        <div className="pr-question"><small>读者想解决的问题</small><p>{note.question}</p></div>
        <h3>行文结构</h3>
        <div className="pr-structure">{([['开篇', note.opening], ['展开', note.middle], ['收束', note.ending]]).map(([label, value]) =>
          <div key={label}><b>{label}</b>{value || '待记录'}</div>)}</div>
        <h3>编辑观察</h3>
        <dl className="pr-facts"><dt>标题切口</dt><dd>{note.angle || '待记录'}</dd>
          <dt>视觉用法</dt><dd>{note.visual || '待记录'}</dd><dt>话题归类</dt><dd>
            {note.tags.length ? note.tags.map(tag => <span className="pr-topic" key={tag}>{tag}</span>) : '待归类'}</dd>
          <dt>待查证</dt><dd>{note.verify || '尚未填写'}</dd></dl>
      </> : <p className="pr-question">这篇文章还没有研究笔记。先读来源片段，再记录一个值得独立回答的问题。</p>}
      {anchor && anchor.version !== detail.version && <details className="pr-anchor">
        <summary>查看原笔记依据 · v{anchor.version} · 第 {anchor.paragraph} 段</summary>
        <div className="pr-passage"><small>{anchor.sourceName} · {anchor.relativePath}</small><blockquote>{anchor.text}</blockquote></div>
      </details>}
      {current && <details className="pr-anchor"><summary>查看来源片段 · v{detail.version}
        {current.paragraphs.length > 0 && ' · 第 ' + paragraph + ' 段'}</summary>
        <PeerPassage snapshot={current} paragraph={paragraph} select={setParagraph}/>
        {source?.url && <small>已登记原文链接　{source.url}</small>}
      </details>}
      <div className="pr-actions"><StudioButton primary disabled={!current?.paragraphs.length} onClick={() => edit('note')}>
        <Icon name="pen-line"/>{status === 'stale' ? '复查并更新笔记' : note ? '编辑研究笔记' : '记录研究笔记'}</StudioButton></div>
    </>}
  </>;
}
