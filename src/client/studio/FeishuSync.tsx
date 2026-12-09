import { useEffect, useRef, useState } from 'react';
import type { LibraryDetail } from '@/shared/library';
import { errorText, type LibraryScope } from './library-display';
import { StudioButton } from './ui';

export function FeishuSync({ accountId, rpc, detail, saved }: LibraryScope & {detail:LibraryDetail; saved(next:LibraryDetail):void}) {
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function sync(file?: File) {
    if (pending.current) return;
    const op = new AbortController(); pending.current = op; setWorking(true); setMessage('');
    try {
      if (file && file.size > 2 * 1024 * 1024) throw Error('文件超过 2 MiB，请拆分正文。');
      const markdown = file ? await file.text() : undefined;
      if (file && (!markdown?.trim() || markdown.includes('\u0000'))) throw Error('请选择非空的 Markdown 或 TXT 文本。');
      op.signal.throwIfAborted();
      const result = await rpc.call<LibraryDetail>('library/syncFeishu', {account_id:accountId,id:detail.id,revision:detail.revision,
        ...(file ? { markdown } : {})},op.signal);
      if (!op.signal.aborted) {setMessage(result.revision===detail.revision ? '正文与已保存版本相同。' : '已保存正文版本。');saved(result);}
    } catch(e) {if (!op.signal.aborted) setMessage(errorText(e));}
    finally {pending.current=null;if (!op.signal.aborted) setWorking(false);}
  }
  return <section className="lb-rights"><h3>更新飞书正文</h3><p>使用本机个人飞书身份读取文档，或选择从此链接导出的 Markdown / TXT。新版本默认仅供本机使用。</p>
    <div className="lb-actions"><StudioButton disabled={working || (!!detail.latestVersion && !detail.rights.local)} onClick={()=>void sync()}>{working?'正在读取…':'从个人飞书拉取'}</StudioButton>
    <label>导入导出正文<input type="file" accept=".md,.markdown,.txt" disabled={working || (!!detail.latestVersion && !detail.rights.local)} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file) void sync(file);}}/></label></div>
    {message && <p role="status">{message}</p>}</section>;
}
