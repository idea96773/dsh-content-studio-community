import { useState } from 'react';
import {
  allowsOriginalLink, platforms, platformNames, type DeliveryFile, type DeliveryDraft, type DraftFields, type Platform,
} from '@/shared/delivery';
import type { DeliveryPanelProps } from './DeliveryPage';
import { htmlDocument } from './VisualArticle';
import { Card, StudioButton } from './ui';

const roles = { wechat: '公众号长文', toutiao: '信息流文章', zhihu: '问答解读', xhs: '收藏笔记' };
function download(file: DeliveryFile) {
  const content = file.mime==='text/html' ? htmlDocument(file.content,file.filename.replace(/\.html$/i,'')) : file.content;
  const url = URL.createObjectURL(new Blob([content], { type: file.mime + ';charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = file.filename;
  document.body.append(anchor);
  try { anchor.click(); } finally { anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
export function DeliveryDrafts(props: DeliveryPanelProps) {
  const [platform, setPlatform] = useState<Platform>('wechat');
  const { view, busy, run } = props;
  const draft = view.drafts.find(d => d.platform === platform);
  const candidate = view.candidates.find(c => c.platform === platform && c.sourceVersion === view.sourceVersion);
  const stale = !!draft && draft.sourceVersion !== view.sourceVersion;
  return <div className="dl-stack"><div className="dl-platforms" aria-label="选择平台">{platforms.map(p => {
    const d = view.drafts.find(d => d.platform === p);
    return <button type="button" key={p} aria-pressed={p === platform} disabled={busy} onClick={() => setPlatform(p)}>
      <strong>{platformNames[p]}</strong><small>{d ? d.sourceVersion !== view.sourceVersion ? '母稿已改版' : d.reviewedBy && view.approved ? '已复核' : '待复核' : roles[p]}</small></button>;
  })}</div><Card title={platformNames[platform] + ' · ' + roles[platform]}>
    {!view.approved && <p className="dl-alert">请先在质量审核中签核当前母稿，随后可生成、编辑及导出平台稿。</p>}
    {stale && <p className="dl-alert">这份平台稿来自母稿 {draft.sourceVersion.slice(0, 8)}，请核对后从当前版本重新生成。</p>}
    {!draft || stale ? <>
      {draft && <details><summary>查看旧版平台稿</summary><h3>{draft.title}</h3><div className="dl-body">{draft.body}</div></details>}
      <p>采用已签核母稿的原文、摘要和小标题整理成{roles[platform]}，生成后可逐段编辑。</p>
      <StudioButton primary disabled={!view.approved || busy} onClick={() => void run('delivery/derive', {platform}, '已生成可编辑的平台稿。')}>
        {stale ? '以当前母稿替换旧版平台稿' : '生成平台稿'}</StudioButton></>
      : <DraftEditor key={platform + draft.revision} platform={platform} draft={draft} {...props}/>}
  </Card><Card title="AI 改写候选" aside={<small>使用当前账号配置的文本模型</small>}>
    <div className="dl-form"><p>生成时会把本版母稿的标题与整理后的正文发送给已配置模型，可能产生用量。候选经编辑采用后进入平台稿复核。</p>
      <div><StudioButton disabled={busy || !view.approved} onClick={() => void run('delivery/rewrite', {platform, consent:true}, '模型候选已保存，可对照母稿后采用。')}>
        {candidate ? '重新生成 AI 候选' : '发送正文并生成 AI 候选'}</StudioButton></div>
      {candidate && <><h3 className="dl-article-title">{candidate.title}</h3><div className="dl-body">{candidate.body}</div>
        <div><StudioButton disabled={!view.approved || busy} onClick={() => void run('delivery/adopt', {platform, candidateId:candidate.id}, '已采用候选，请编辑并复核平台稿。')}>
          {draft ? '采用并替换当前平台稿' : '采用为平台稿'}</StudioButton></div></>}
    </div>
  </Card></div>;
}
function DraftEditor({ view, draft, platform, busy, run }: DeliveryPanelProps & { draft: DeliveryDraft; platform: Platform }) {
  const [fields, setFields] = useState<DraftFields>(draft), [tags, setTags] = useState(draft.tags.join('，'));
  const [reviewer, setReviewer] = useState(''), [checked, setChecked] = useState(false);
  const values: DraftFields = { title: fields.title, body: fields.body, originalLink: fields.originalLink, tags: tags.split(/[,，]/).map(t=>t.trim()).filter(Boolean) };
  const dirty = values.title !== draft.title || values.body !== draft.body || values.originalLink !== draft.originalLink || tags !== draft.tags.join('，');
  const ready = view.approved && !dirty && !!draft.reviewedBy && !busy;
  const output = (format: 'markdown' | 'html', copy: boolean) => void run('delivery/export', { platform, format, ...(format==='html' ? {expectedLayoutRevision:view.layout?.revision ?? 0} : {}) },
    copy ? '已复制平台稿。' : '已生成本地下载文件。', async file => {
      if (!copy) { download(file); return; }
      if (file.mime === 'text/html' && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([file.content], {type:'text/html'}) })]);
      } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(file.content);
      else throw Error('当前页面无法访问剪贴板，请下载文件。');
    });
  return <div className="dl-form"><small>母稿 {draft.sourceVersion.slice(0,8)} · 平台稿 v{draft.revision}</small>
    <label>平台标题<input value={fields.title} maxLength={500} onChange={e => setFields({...fields, title:e.target.value})}/></label>
    <label>正文<textarea rows={12} value={fields.body} onChange={e => setFields({...fields, body:e.target.value})}/></label>
    <label>标签（以逗号分隔）<input value={tags} onChange={e => setTags(e.target.value)}/></label>
    {allowsOriginalLink(platform) && <label>公众号首发原文（可选）<input type="url" placeholder="https://mp.weixin.qq.com/s/…" value={fields.originalLink}
      onChange={e => setFields({...fields, originalLink:e.target.value})}/><small>导出时附在文末的{platform === 'zhihu' ? '参考与延伸阅读' : '延伸阅读'}处。</small></label>}
    <div><StudioButton disabled={!dirty || busy || !view.approved} onClick={() => void run('delivery/saveDraft', { platform, fields: values }, '平台修改已保存，请复核新版本。')}>保存平台修改</StudioButton></div>
    <fieldset disabled={busy || dirty || !view.approved} className="dl-confirm"><legend>平台稿复核</legend>
      {draft.reviewedBy ? <p>已由 {draft.reviewedBy} 于 {new Date(draft.reviewedAt).toLocaleString()} 复核。</p> :
        <><label className="dl-check"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>已对照母稿及核验依据，检查标题、正文、标签和引导语</label>
          <label>平台稿复核人<input value={reviewer} maxLength={200} onChange={e => setReviewer(e.target.value)}/></label>
          <StudioButton disabled={busy || !checked || !reviewer.trim() || dirty || !view.approved}
            onClick={() => void run('delivery/approveDraft', { platform, reviewer, checked }, '平台稿已复核。')}>确认平台稿</StudioButton></>}
    </fieldset>
    <div className="dl-actions"><StudioButton primary disabled={!ready} onClick={() => output('markdown', false)}>下载 Markdown</StudioButton>
      <StudioButton disabled={!ready} onClick={() => output('markdown', true)}>复制 Markdown</StudioButton>
      {platform === 'wechat' && <><StudioButton disabled={!ready} onClick={() => output('html', false)}>下载排版 HTML</StudioButton>
        <StudioButton disabled={!ready} onClick={() => output('html', true)}>复制公众号排版</StudioButton></>}</div>
  </div>;
}
