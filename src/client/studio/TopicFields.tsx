import { sameTopicRef, type TopicRef } from '@/shared/topic-center';
import { categories, origins, type TopicCatalog, type TopicDraft } from './TopicDraft';
import { StudioButton } from './ui';

export function TopicFields({ draft, catalog, create, change }: {
  draft: TopicDraft; catalog: TopicCatalog; create: boolean; change(next: TopicDraft): void;
}) {
  const { fields, refs } = draft;
  const peers = catalog.items.filter(source => source.category === 'peer' && source.question);
  const obsolete = refs.filter(ref => !catalog.items.some(option => sameTopicRef(ref, option.ref)));
  function field<K extends keyof typeof fields>(key: K, value: typeof fields[K]) {
    change({ ...draft, fields: { ...fields, [key]: value }, titleSourceId:
      key === 'title' && (!String(value).trim() || !fields.title) ? null : draft.titleSourceId });
  }
  function removeSource(id: string) {
    const clearTitle = draft.titleSourceId === id;
    change({ ...draft, refs: refs.filter(ref => ref.id !== id),
      fields: clearTitle ? { ...fields, title: '' } : fields, titleSourceId: clearTitle ? null : draft.titleSourceId });
  }
  function addSource(ref: TopicRef, bringQuestion?: string) {
    const linkedTitle = !fields.title.trim() && !!bringQuestion;
    change({ ...draft, refs: [...refs.filter(old => old.id !== ref.id), ref],
      dependencies: [...draft.dependencies.filter(old => old.id !== ref.id), ref],
      fields: { ...fields, ...(bringQuestion && { origin: 'peer' }), ...(linkedTitle && { title: bringQuestion }) },
      titleSourceId: linkedTitle ? ref.id : draft.titleSourceId });
  }
  return <>
    <label>选题来源<select value={fields.origin} onChange={event => field('origin', event.target.value as typeof fields.origin)}>
      {Object.entries(origins).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
    {(create || !fields.title.trim()) && peers.length > 0 && <label>从已复核笔记带入读者问题<select value="" onChange={event => {
      const source = peers.find(option => option.ref.id === event.target.value);
      if (source) addSource(source.ref, source.question);
    }}><option value="">选择笔记（可选）</option>{peers.map(source => <option key={source.ref.id} value={source.ref.id}>{source.title}</option>)}</select></label>}
    <label>选题名称（必填）<input aria-required="true" maxLength={4000} value={fields.title} onChange={event => field('title', event.target.value)}/></label>
    <label>目标读者<input maxLength={4000} value={fields.readers} onChange={event => field('readers', event.target.value)}/></label>
    <label>文章切入角度<textarea maxLength={4000} value={fields.angle} onChange={event => field('angle', event.target.value)}/></label>
    <label>栏目<select value={fields.columnId ?? ''} onChange={event => field('columnId', event.target.value)}>
      <option value="">栏目待定</option>
      {fields.columnId && !catalog.columns.some(column => column.id === fields.columnId) && <option value={fields.columnId}>原栏目已停用</option>}
      {catalog.columns.map(column => <option key={column.id} value={column.id}>{column.name}</option>)}</select></label>
    <label>内容形式<input maxLength={4000} value={fields.format} onChange={event => field('format', event.target.value)}/></label>
    <fieldset className="tc-sources"><legend>关联当前账号的线索和依据</legend>
      {catalog.items.map(source => <label className="tc-check" key={source.ref.id}>
        <input type="checkbox" checked={refs.some(ref => sameTopicRef(ref, source.ref))}
          onChange={event => event.target.checked ? addSource(source.ref) : removeSource(source.ref.id)}/>
        {source.title} · {categories[source.category]} · v{source.ref.version}</label>)}
      {!catalog.items.length && <small>本账号暂无可用资料，可先保存读者问题或编辑手记。</small>}
      {obsolete.map(ref => <div key={ref.id} className="tc-warning">原关联资料需重新核对，可选择当前版本或移除该关联。
        <StudioButton onClick={() => removeSource(ref.id)}>移除原关联</StudioButton></div>)}
    </fieldset>
    <label className="tc-check"><input type="checkbox" checked={fields.medical} onChange={event => field('medical', event.target.checked)}/>文章涉及医学事实或数值判断</label>
  </>;
}
