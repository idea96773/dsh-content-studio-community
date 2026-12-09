import { useState, type FormEvent } from 'react';
import { TITLE_BODY_LIMIT, type TitleInput, type TitleMode } from '@/shared/title-lab';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { Card, StudioButton } from './ui';

type Source = 'topic' | 'original' | 'article' | 'linked';
const sources: [Source, string][] = [
  ['topic', '选题'], ['article', '正文或段落'], ['original', '原标题'], ['linked', '账号内稿件'],
];
const prompts = {
  topic: '这篇文章准备回答什么问题？',
  article: '粘贴要生成标题的正文，可保留小标题与段落编号。',
  original: '输入原标题，并在下方补充需要保留的事实和关键词。',
};

export function TitleLabGenerate({ mode, busy, generate, close, cancel }: {
  mode: TitleMode;
  busy: boolean;
  generate(input: TitleInput): void;
  close?: () => void;
  cancel?: () => void;
}) {
  const { snapshot, refreshSnapshot } = useStore();
  const articles = snapshot.status === 'ready' ? snapshot.data.articles : [];
  const [source, setSource] = useState<Source>('topic');
  const [drafts, setDrafts] = useState({ topic: '', article: '', original: '' });
  const [articleId, setArticleId] = useState('');
  const [evidence, setEvidence] = useState('');
  const [expanded, setExpanded] = useState(false);
  const linked = articles.find(a => a.id === articleId);
  const text = source === 'linked' ? linked?.title ?? '' : drafts[source].trim();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!text || busy) return;
    generate({
      kind: source === 'linked' ? 'article' : source,
      text,
      ...(source === 'linked' ? { articleId } : {}),
      evidence: evidence.trim(),
      expanded: mode === 'skill' && expanded,
    });
  }
  return <Card title="生成一批标题" aside={close && <StudioButton disabled={busy} onClick={close}>收起</StudioButton>}>
    <form className="tl-form" onSubmit={submit}>
      <fieldset disabled={busy}>
        <legend className="ww-sr-only">生成素材</legend>
        <div className="tl-source-options" role="group" aria-label="输入类型">
          {sources.map(([value, label]) => <button type="button" key={value} aria-pressed={source === value}
            onClick={() => setSource(value)}>{label}</button>)}
        </div>
        {source === 'linked' ? <label>当前账号稿件
          <select value={articleId} onChange={e => setArticleId(e.target.value)}>
            <option value="">{articles.length ? '选择已保存的稿件' : snapshot.status === 'loading' ? '正在读取稿件…' : '暂无可选稿件'}</option>
            {articles.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}
          </select>
        </label> : <label>{sources.find(([key]) => key === source)?.[1]}
          <textarea rows={source === 'article' ? 5 : 2} required value={drafts[source]} maxLength={TITLE_BODY_LIMIT}
            placeholder={prompts[source]} onChange={e => setDrafts({ ...drafts, [source]: e.target.value })}/>
        </label>}
        {source === 'linked' && snapshot.status === 'error' && <div role="alert">
          稿件读取失败 <StudioButton onClick={() => void refreshSnapshot()}>重新读取稿件</StudioButton>
        </div>}
        <label>可用证据 <small>选填</small>
          <textarea rows={2} maxLength={20000} value={evidence} onChange={e => setEvidence(e.target.value)}
            placeholder="粘贴获授权使用的原文摘录，注明来源、页码或段落。"/>
        </label>
        {mode === 'skill' && <label className="tl-check"><input type="checkbox" checked={expanded}
          onChange={e => setExpanded(e.target.checked)}/>扩展候选池（最多 18 条）</label>}
      </fieldset>
      <p className="tl-model-scope">生成时，已配置的文本模型将收到所选素材、填写的证据、当前账号定位及本模式的本地提示词。</p>
      <div className="tl-actions tl-generate-foot"><small>{mode === 'feishu' ? '通用标题 · 15 个候选，5 种推荐用途' :
        'Skill 原用于科技与互联网内容。医疗稿件仍需逐项核验。'}</small>
        {busy && cancel && <StudioButton onClick={cancel}>取消生成</StudioButton>}
        <StudioButton primary type="submit" disabled={busy || !text}><Icon name="sparkles"/>
          {busy ? '正在生成…' : '生成候选标题'}
        </StudioButton>
      </div>
    </form>
  </Card>;
}
