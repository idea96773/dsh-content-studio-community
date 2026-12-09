import { useEffect, useRef, useState } from 'react';
import type { ArticleDetail } from '@/shared/contract';
import { decodeManuscript, directImportIssue } from '@/shared/manuscript-import';
import { Icon } from '../components/Icon';
import { useStore } from '../store';
import { StudioButton, StudioModal } from './ui';

export function ImportManuscript({ primary = false, label = '导入已有母稿' }: { primary?: boolean; label?: string }) {
  const { rpc, navigate, refreshSnapshot } = useStore();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const key = useRef('');
  const fileRead = useRef(0);

  useEffect(() => () => {
    request.current?.abort();
    fileRead.current++;
  }, []);

  function close() {
    if (!request.current) {
      setOpen(false);
      fileRead.current++;
    }
  }

  async function save() {
    if (request.current) return;
    if (!title.trim() || !markdown.trim()) {
      setError('请填写题名和正文。');
      return;
    }
    const op = new AbortController();
    request.current = op;
    setBusy(true);
    setError('');
    try {
      const issue = directImportIssue(markdown);
      if (issue) throw Error(issue);
      const article = await rpc.call<ArticleDetail>(
        'article/save',
        {
          creationKey: key.current,
          slug: 'manuscript-' + key.current,
          title: title.trim(),
          digest: '',
          markdown,
          theme: 'default',
        },
        op.signal,
      );
      if (!op.signal.aborted) {
        setOpen(false);
        setTitle('');
        setMarkdown('');
        key.current = '';
        await refreshSnapshot();
        if (!op.signal.aborted) navigate({ kind: 'article', id: article.id });
      }
    } catch (e) {
      if (!op.signal.aborted) setError(String(e));
    } finally {
      request.current = null;
      if (!op.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={primary ? 'cs-import-trigger cs-import-trigger--primary' : 'cs-import-trigger'}
        onClick={() => {
          if (!key.current) key.current = crypto.randomUUID();
          setError('');
          setOpen(true);
        }}
      >
        <Icon name="plus" size={16} />
        <span>{label}</span>
      </button>
      <StudioModal
        open={open}
        onClose={close}
        title="导入已有母稿"
        closeLabel="关闭"
        footer={
          <>
            <StudioButton disabled={busy} onClick={close}>取消</StudioButton>
            <StudioButton primary disabled={busy} onClick={() => void save()}>
              {busy ? '正在保存…' : '保存到当前账号'}
            </StudioButton>
          </>
        }
      >
        <div className="release-card">
          <p>
            在当前账号创建可编辑的文章，无需配置 AI 模型即可离线导入与编辑。可粘贴正文，或选择本机 Markdown / TXT；若稿件含本地配图，请在「资料库」导入整个目录后再从资料详情打开。
          </p>
          <label className="release-field">
            从文件读取
            <input
              type="file"
              accept=".md,.markdown,.txt"
              disabled={busy}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const token = ++fileRead.current;
                try {
                  if (f.size > 2 * 1024 * 1024) throw Error('请使用 2 MiB 以内的正文');
                  const content = decodeManuscript(new Uint8Array(await f.arrayBuffer()));
                  if (token !== fileRead.current) return;
                  const issue = directImportIssue(content);
                  setMarkdown(content);
                  if (!title) {
                    setTitle((/^#\s+(.+)$/m.exec(content)?.[1] ?? f.name.replace(/\.[^.]+$/, '')).slice(0, 180));
                  }
                  setError(issue);
                } catch (err) {
                  if (token === fileRead.current) setError(String(err));
                }
              }}
            />
          </label>
          <label className="release-field">
            母稿题名
            <input maxLength={180} value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="release-field">
            文章正文
            <textarea
              rows={7}
              maxLength={2 * 1024 * 1024}
              value={markdown}
              disabled={busy}
              onChange={(e) => setMarkdown(e.target.value)}
            />
          </label>
          {error && <p role="alert" className="release-error">{error}</p>}
          {error.includes('「资料库」') && <StudioButton onClick={() => { close(); navigate({kind:'library'}); }}>前往资料库导入目录</StudioButton>}
        </div>
      </StudioModal>
    </>
  );
}
