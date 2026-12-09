import { useEffect, useRef, useState } from 'react';
import type { LibraryDetail } from '@/shared/library';
import { Icon } from '../components/Icon';
import { StudioModal } from './ui';
import { errorText, type LibraryScope } from './library-display';

interface Preview { mime: string; width: number; height: number; size: number; dataUrl: string }

export function LibraryAttachment({ rpc, accountId, id, version, asset }: LibraryScope & {
  id: string; version: number; asset: LibraryDetail['assets'][number];
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [thumbnail, setThumbnail] = useState<Preview>();
  const [original, setOriginal] = useState<Preview>();
  const [error, setError] = useState('');
  const filename = asset.relativePath.split(/[\\/]/u).at(-1) ?? asset.relativePath;
  useEffect(() => {
    if (!button.current || !window.IntersectionObserver) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible && !open) return;
    const request = new AbortController();
    setError('');
    void rpc.call<Preview>('library/assetData', { account_id: accountId, id, version, hash: asset.hash, thumbnail: !open }, request.signal)
      .then(data => { if (!request.signal.aborted) (open ? setOriginal : setThumbnail)(data); })
      .catch(e => { if (!request.signal.aborted) setError(errorText(e)); });
    return () => request.abort();
  }, [rpc, accountId, id, version, asset.hash, visible, open]);
  return <>
    <button ref={button} type="button" className="lb-asset-chip" title={asset.relativePath} onClick={() => setOpen(true)}>
      <span className="lb-asset-icon">{thumbnail ? <img src={thumbnail.dataUrl} alt=""/> : <Icon name="image" size={16}/>}</span>
      <span className="lb-asset-meta"><strong>{filename}</strong><small>{error || asset.mime}</small></span>
    </button>
    {open && <StudioModal open title={filename} closeLabel="关闭" onClose={() => { setOpen(false); setOriginal(undefined); }}>
      {error ? <p role="alert">{error}</p> : original ? <>
        <img className="lb-asset-original" alt={filename} src={original.dataUrl}/>
        <p>{original.width} × {original.height} · {original.mime} · {original.size.toLocaleString()} 字节 · {asset.relativePath}</p>
      </> : <p role="status">正在读取原图…</p>}
    </StudioModal>}
  </>;
}
