import { useMemo, useState } from 'react';
import type { ManuscriptHistory } from '@/shared/manuscript-history';
import { themeName } from './ThemePicker';
import { paragraphDiff } from './paragraph-diff';

type Version = ManuscriptHistory['versions'][number];
const fields = [['title', '标题'], ['digest', '摘要'], ['theme', '排版主题']] as const;

export function ManuscriptComparison({ selected, current, onlyChanged, onFilter }: {
  selected: Version; current: Version; onlyChanged: boolean; onFilter: (only: boolean) => void;
}) {
  const rows = useMemo(() => paragraphDiff(selected.markdown, current.markdown), [selected.markdown, current.markdown]);
  const visible = useMemo(() => onlyChanged ? rows.filter(row => row.kind !== 'same') : rows, [rows, onlyChanged]);
  const [limit, setLimit] = useState(100);
  const metadata = fields.filter(([key]) => !onlyChanged || selected[key] !== current[key]);
  const oldVersion = 'v' + selected.number;
  const newVersion = 'v' + current.number;
  return <article className="ms-history__comparison">
    <div className="ms-history__bar">
      <h3>{selected.number === current.number ? '当前母稿 ' + newVersion : oldVersion + ' 对比当前 ' + newVersion}</h3>
      <label><input type="checkbox" checked={onlyChanged} onChange={e => { setLimit(100); onFilter(e.target.checked); }} /> 只看变更</label>
    </div>
    <div className="ms-history__labels"><h4>正文差异</h4><small>− 历史内容　＋ 当前内容</small></div>
    <div className="ms-history__rows">
      {visible.slice(0, limit).map((row, i) => <div className={'ms-history__row ms-history__row--' + row.kind} key={i}>
        <span aria-hidden="true">{row.kind === 'same' ? '·' : row.kind === 'delete' ? '−' : '＋'}</span>
        <div><small>{row.kind === 'same' ? '当前第 ' + row.after + ' 段 · 两版相同' : row.kind === 'delete'
          ? '第 ' + row.before + ' 段 · ' + oldVersion + ' 删除' : '第 ' + row.after + ' 段 · ' + newVersion + ' 新增'}</small><p>{row.text}</p></div>
      </div>)}
      {!visible.length && <p className="ms-history__empty">两个版本没有正文差异。</p>}
      {visible.length > limit && <button type="button" className="ms-history__more" onClick={() => setLimit(n => n + 100)}>显示更多段落（剩余 {visible.length - limit}）</button>}
    </div>
    <div className="ms-history__labels"><h4>稿件信息</h4></div>
    {metadata.length ? <dl className="ms-history__fields">{metadata.map(([key, name]) => {
      const format = (value: string) => (key === 'theme' ? themeName(value) : value) || '（空）';
      return <div key={key}><dt>{name}</dt><dd>{selected[key] === current[key] ? format(current[key]) :
        <><span className="ms-history__old">{oldVersion}　{format(selected[key])}</span><span className="ms-history__new">{newVersion}　{format(current[key])}</span></>}</dd></div>;
    })}</dl> : <p className="ms-history__empty">标题、摘要和排版主题一致。</p>}
  </article>;
}
