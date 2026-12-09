import type { WritingDetail, WritingFields } from '@/shared/writing-brief';
import type { LibraryRights } from '@/shared/library';
import { categories } from './TopicDraft';
import { StudioButton, StudioModal } from './ui';

export type BriefInput = Omit<WritingFields,'outline'> & { outlineText: string };
export const inputFrom = ({outline,...rest}: WritingFields): BriefInput => ({...rest,outlineText:outline.join('\n')});
export const fieldsFrom = ({outlineText,...rest}: BriefInput): WritingFields => ({
  ...rest, outline:outlineText.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
});
export function validateBrief(input: BriefInput, confirm: boolean) {
  if (confirm && !input.question.trim()) return {field:'question',message:'请填写作者要回答的问题'};
  if (confirm && !input.boundary.trim()) return {field:'boundary',message:'请填写内容边界'};
  const {outline} = fieldsFrom(input);
  if (outline.length > 20 || outline.some(section => section.length > 120)) return {field:'outlineText',message:'建议结构最多 20 节，每节最多 120 字'};
}
function rightsText(rights?: LibraryRights) {
  if (!rights?.local) return '本机使用未授权';
  return ['本机可读', rights.deepseek && '可发 DeepSeek', rights.openai && '可发 OpenAI', rights.youchuang && '可发优创 AI 生图',
    rights.quote && '可对外引用', rights.visual && '可制作视觉素材'].filter(Boolean).join(' · ');
}
function Sources({ detail }: {detail: WritingDetail}) {
  const card = detail.card!;
  return <aside className="wb-paper wb-aside"><h2>随题资料</h2>
    {card.refs.length ? card.refs.map(source => <details key={source.ref.id}>
      <summary>{source.title} · v{source.ref.version}</summary>
      <p>{categories[source.category]}{source.ref.paragraph && ' · 第 ' + source.ref.paragraph + ' 段'}
        {source.ref.peerRevision && ' · 同行笔记 v' + source.ref.peerRevision}</p>
      <p>{rightsText(detail.rights[source.ref.id])}</p>
      {source.sourceName && <small>{source.sourceName} · {source.relativePath}</small>}
      <blockquote>{source.excerpt}</blockquote>
    </details>) : <p>此题未关联资料。</p>}
    <h2>入队核对记录</h2><dl><dt>写作依据和适用范围</dt><dd>{card.review?.evidence}</dd>
      <dt>与旧题的区别</dt><dd>{card.review?.difference}</dd></dl>
  </aside>;
}
interface EditorProps {
  detail: WritingDetail; input: BriefInput; busy: boolean; preview: boolean; dirty: boolean;
  onEdit(input: BriefInput): void; save(): void; showPreview(): void; closePreview(): void; confirm(): void;
}
export function WritingBriefEditor({detail,input,busy,preview,dirty,onEdit,save,showPreview,closePreview,confirm}: EditorProps) {
  const card = detail.card!;
  function field(key: keyof BriefInput, label: string, limit?: number, lines = 3) {
    return <label htmlFor={'wb-' + key}>{label}
      {key === 'title' ? <input id={'wb-' + key} maxLength={limit} value={input[key]} placeholder="留空由作者拟题"
        onChange={event => onEdit({...input,[key]:event.target.value})}/> :
        <textarea id={'wb-' + key} rows={lines} maxLength={limit} value={input[key]}
          onChange={event => onEdit({...input,[key]:event.target.value})}/>}</label>;
  }
  return <div className="wb-editor"><section className="wb-paper">
    <small>选题修订 v{detail.topicRevision} · {detail.revision ? '任务书 v' + detail.revision : '新任务书'}{dirty && ' · 有未保存修改'}</small>
    <h2>{detail.title}</h2><p>{card.fields.readers} · {card.fields.format || '形式待定'}</p>
    <dl><dt>切入角度</dt><dd>{card.fields.angle}</dd></dl>
    {card.fields.medical && <p className="wb-note">医学成稿须由人工复核出处、主张及适用范围。</p>}
    <fieldset disabled={busy}>{field('question','作者要回答的问题',4000)}
      {field('boundary','内容边界',4000)}{field('outlineText','建议结构（每行一节）',undefined,4)}
      {field('title','指定成稿标题',64)}</fieldset>
    <footer><StudioButton disabled={busy} onClick={save}>保存草稿</StudioButton>
      <StudioButton primary disabled={busy} onClick={showPreview}>预览交接单</StudioButton></footer>
  </section><Sources detail={detail}/>
    {preview && <StudioModal open title="任务书交接单" closeLabel="关闭交接单" onClose={closePreview} className="wb-dialog"
      footer={<>
        <StudioButton onClick={closePreview}>返回编辑</StudioButton>
        <StudioButton primary disabled={busy} onClick={confirm}>确认任务书</StudioButton>
      </>}
    >
      <div className="wb-preview"><h3>{detail.title}</h3><dl>
        {Object.entries({'目标读者':card.fields.readers,'切入角度':card.fields.angle,'作者要回答的问题':input.question,
          '内容边界':input.boundary,'建议结构':input.outlineText || '由作者拟定','指定成稿标题':input.title || '由作者拟题',
          '随题资料':card.refs.map(s => s.title + ' · v' + s.ref.version + ' · ' + rightsText(detail.rights[s.ref.id])).join('\n') || '无随题资料',
          '核对依据和适用范围':card.review?.evidence,'与旧题的区别':card.review?.difference}).map(([k,v]) =>
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {card.fields.medical && <p className="wb-note">医学成稿须经人工审核。</p>}
      </div></StudioModal>}
  </div>;
}
