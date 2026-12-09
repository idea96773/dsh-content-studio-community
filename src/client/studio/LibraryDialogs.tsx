import { useId, useEffect, useRef, useState } from 'react';
import { normalizeFeishuUrl, type LibraryCategory, type LibraryDetail, type LibraryList, type LibraryPreview } from '@/shared/library';
import { LibraryDirectoryField } from './LibraryDirectoryField';
import { categories, categoryIds, errorText, type LibraryScope } from './library-display';
import { StudioButton, StudioModal } from './ui';

function CategoryField({ value, change, disabled }: {
  value: LibraryCategory; change(value: LibraryCategory): void; disabled: boolean;
}) {
  return <label className="lb-field">归档类别<select value={value} disabled={disabled}
    onChange={e => change(e.target.value as LibraryCategory)}>{categoryIds.map(id =>
      <option key={id} value={id}>{categories[id]}</option>)}</select></label>;
}

const statuses = { new: '新增', duplicate: '内容相同', updated: '同源更新', unsupported: '格式待支持', unreadable: '无法读取' } as const;
type DialogScope = LibraryScope & { close(): void };

export function ImportDirectory({ rpc, accountId, done, close, initialDirectory = '', autoScan = false, remember = false, onDirectoryUsed }: DialogScope & {
  done(list: LibraryList, notice: string): void;
  initialDirectory?: string;
  autoScan?: boolean;
  remember?: boolean;
  onDirectoryUsed?(directory: string): void;
}) {
  const formId = useId();
  const [directory, setDirectory] = useState(initialDirectory);
  const [category, setCategory] = useState<LibraryCategory>('own');
  const [preview, setPreview] = useState<LibraryPreview | null>(null);
  const [keepBothFormats, setKeepBothFormats] = useState(false);
  const [step, setStep] = useState<'scan' | 'commit' | null>(null);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const token = useRef('');
  const scanning = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const pending = useRef<'scan' | 'commit' | null>(null);
  const autoTriggered = useRef(false);
  const cancelToken = (value: string) => rpc.call('library/cancel', { account_id: accountId, token: value }).catch(() => {});
  useEffect(() => {
    mounted.current = true;
    if (autoScan && initialDirectory.trim() && !autoTriggered.current) {
      autoTriggered.current = true;
      void scan(false, initialDirectory.trim());
    }
    return () => {
      mounted.current = false;
      scanning.current?.abort();
      if (token.current && pending.current !== 'commit') {
        void rpc.call('library/cancel', { account_id: accountId, token: token.current }).catch(() => {});
      }
    };
  }, [rpc, accountId]);
  function invalidate() {
    if (token.current) void cancelToken(token.current);
    token.current = '';
    setPreview(null); setStale(false); setError('');
  }
  async function scan(keepBoth = keepBothFormats, dirOverride?: string) {
    const targetDir = (dirOverride ?? directory).trim();
    if (pending.current || !targetDir) return;
    const operation = new AbortController();
    scanning.current = operation;
    pending.current = 'scan'; setStep('scan'); invalidate();
    try {
      const next = await rpc.call<LibraryPreview>('library/preflight', { account_id: accountId, directory: targetDir,
        ...(autoScan && targetDir === initialDirectory ? { savedDirectory: true } : {}),
        ...(keepBoth ? { keepBothFormats: true } : {}) }, operation.signal);
      // A transport can finish despite cancellation. Release any token it returns.
      if (operation.signal.aborted || !mounted.current) { void cancelToken(next.token); return; }
      token.current = next.token; setPreview(next);
    } catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { scanning.current = null; pending.current = null; if (mounted.current) setStep(null); }
  }
  async function commit() {
    if (pending.current || !preview || stale) return;
    pending.current = 'commit'; setStep('commit'); setError('');
    try {
      if (remember) {
        const saved = await rpc.call<{ directory: string }>('library/watchDir/set', { account_id: accountId, token: preview.token });
        onDirectoryUsed?.(saved.directory);
        if (!hasReadable) {
          await cancelToken(preview.token);
          token.current = '';
          const list = await rpc.call<LibraryList>('library/list', { account_id: accountId });
          if (mounted.current) done(list, '固定采集目录已保存，目录中暂无可导入的文章。');
          return;
        }
      }
      const list = await rpc.call<LibraryList>('library/commit', { account_id: accountId, token: preview.token, category });
      token.current = '';
      if (!mounted.current) return;
      const counts = (Object.keys(statuses) as (keyof typeof statuses)[]).map(status => {
        const count = preview.rows.filter(row => row.status === status).length;
        return count ? statuses[status] + ' ' + count + ' 份' : '';
      }).filter(Boolean);
      done(list, '已完成导入。' + counts.join('，') + '。');
    } catch (e) {
      if (mounted.current) { setError(errorText(e)); setStale(true); }
      else if (token.current) void cancelToken(token.current);
    } finally { pending.current = null; if (mounted.current) setStep(null); }
  }
  function dismiss() { if (pending.current !== 'commit') close(); }
  const hasReadable = preview?.rows.some(r => r.status === 'new' || r.status === 'updated' || r.status === 'duplicate');
  return <StudioModal open title={remember ? "设置固定采集目录" : "导入本地资料"} closeLabel="关闭" onClose={dismiss} className="lb-dialog"
    footer={<>
      <StudioButton disabled={step === 'commit'} onClick={dismiss}>取消</StudioButton>
      {preview && !stale && <StudioButton disabled={!!step} onClick={() => void scan()}>重新预检</StudioButton>}
      <StudioButton primary type="submit" form={formId} disabled={!!step || !directory.trim() || (!!preview && !stale && (remember ? !preview.canRemember : !hasReadable))}>
        {step === 'scan' ? '正在预检…' : step === 'commit' ? '正在导入…' : stale ? '重新预检' : preview ? (remember ? (hasReadable ? '保存目录并导入' : '保存目录') : '确认导入') : '预检来源'}
      </StudioButton>
    </>}
  >
    <form id={formId} className="lb-form" onSubmit={e => { e.preventDefault(); if (preview && !stale) void commit(); else void scan(); }}>
      <p>支持 Markdown、TXT、HTML、PDF 文本层与常见内嵌图、Word（DOCX）、Excel（XLSX）、图片与 ZIP 图文包。可选择目录，也可粘贴单个文件的完整路径。</p>
      <p>原件保留在选定的本机位置，资料库存储版本化正文与关联图片。更新原件后，重新预检同一文件或目录即可导入新版本。</p>
      <details><summary>文档解码与大小限制</summary><p>文字与图像留在本机。文档解码使用 Codex 自带的 Python，也可用 DSH_STUDIO_PYTHON 指定解释器。图片校验需要 Pillow，按实际解码格式保存。PDF 需要 pypdf，扫描件请先做 OCR。单份文档或图片限 8 MiB，纯文本限 2 MiB，ZIP 展开限 16 MiB、512 项。</p></details>
      <LibraryDirectoryField value={directory} disabled={!!step} onChange={value => { invalidate(); setKeepBothFormats(false); setDirectory(value); }}/>
      <CategoryField value={category} change={setCategory} disabled={step === 'commit'}/>
      {preview && <div className="lb-preview" aria-label="预检结果">
        {!!preview.pairs?.length && <div>
          {preview.pairs.map(pair => <p key={pair.markdown}>
            {pair.equivalent
              ? (keepBothFormats ? '同篇两种格式，分别导入' : '同篇两种格式，默认导入 Markdown 一份')
              : '同名两种格式的正文、插图或读取结果有差异，将分别导入。也可选择单个文件导入'}。{pair.markdown} · {pair.html}
          </p>)}
          {preview.pairs.some(pair => pair.equivalent) && <label><input type="checkbox" checked={keepBothFormats} disabled={!!step}
            onChange={e => { const value = e.target.checked; setKeepBothFormats(value); void scan(value); }}/>同篇也分别保留 Markdown 和 HTML</label>}
        </div>}
        <div className="lb-preview-row lb-preview-head"><strong>文件</strong><strong>预检结果</strong></div>
        {preview.rows.map(row => <div className="lb-preview-row" key={row.relativePath}>
          <span>{row.relativePath}</span><div><span className="lb-tag">{statuses[row.status]}
            {!!row.assetCount && ' · 关联 ' + row.assetCount + ' 张图'}</span>
            {row.warnings.map((warning, n) => <small className="lb-warning" key={n}>{warning}</small>)}</div>
        </div>)}
        {!preview.rows.length && <p className="lb-empty">目录中没有可预检的文件。</p>}
      </div>}
      <small>新导入的资料初始权限仅限本机。</small>
      {error && <div className="lb-alert" role="alert">{error}</div>}
    </form>
  </StudioModal>;
}

export function RegisterFeishu({ rpc, accountId, close, done }: DialogScope & { done(detail: LibraryDetail): void }) {
  const formId = useId();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [category, setCategory] = useState<LibraryCategory>('own');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  async function register() {
    if (active.current || !name.trim() || !url.trim()) return;
    const request = new AbortController();
    active.current = request; setBusy(true); setError('');
    try {
      const detail = await rpc.call<LibraryDetail>('library/feishu', {
        account_id: accountId, name: name.trim(), url: normalizeFeishuUrl(url.trim()), category,
      }, request.signal);
      if (!request.signal.aborted) done(detail);
    } catch (e) { if (!request.signal.aborted) setError(errorText(e)); }
    finally { active.current = null; if (!request.signal.aborted) setBusy(false); }
  }
  return <StudioModal open title="登记飞书链接" closeLabel="关闭" onClose={() => { if (!active.current) close(); }} className="lb-dialog"
    footer={<>
      <StudioButton onClick={close} disabled={busy}>取消</StudioButton>
      <StudioButton primary type="submit" form={formId} disabled={busy || !name.trim() || !url.trim()}>{busy ? '正在登记…' : '保存链接登记'}</StudioButton>
    </>}
  >
    <form id={formId} className="lb-form" onSubmit={e => { e.preventDefault(); void register(); }}>
      <p>在当前账号保存飞书来源入口。登记后可重新打开原链接，正文待读取。</p>
      <label className="lb-field">资料名称<input autoFocus required maxLength={160} value={name} disabled={busy} onChange={e => setName(e.target.value)}/></label>
      <label className="lb-field">飞书地址<input required type="url" maxLength={2048} value={url} disabled={busy} onChange={e => setUrl(e.target.value)}/></label>
      <CategoryField value={category} change={setCategory} disabled={busy}/>
      {error && <div className="lb-alert" role="alert">{error}</div>}
    </form>
  </StudioModal>;
}
