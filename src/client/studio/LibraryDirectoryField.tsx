import { useEffect, useId, useRef, useState } from 'react';
import type { HostDirectoryPicker } from '../lib/context';
import { useAccountContext } from './account-context';
import { StudioButton } from './ui';

type Listing = Awaited<ReturnType<NonNullable<HostDirectoryPicker['listDirectory']>>>;

export function LibraryDirectoryField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange(path: string): void;
  disabled?: boolean;
}) {
  const picker = useAccountContext()?.strategyRpc.directoryPicker;
  const id = useId();
  const [listing, setListing] = useState<Listing | null>(null);
  const [message, setMessage] = useState('');
  const [picking, setPicking] = useState(false);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  async function browse(path?: string, native = false) {
    operation.current?.abort();
    const current = new AbortController();
    operation.current = current;
    setPicking(true);
    setMessage('');
    try {
      if (native && picker?.pickDirectory) {
        try {
          const selected = await picker.pickDirectory();
          if (selected && !current.signal.aborted) onChange(selected);
          return;
        } catch {
          // The web profile may offer only the host directory listing capability.
        }
      }
      if (!picker?.listDirectory) throw Error();
      const next = await picker.listDirectory(path, current.signal);
      if (!current.signal.aborted) setListing(next);
    } catch {
      if (!current.signal.aborted) setMessage('当前目录无法浏览，请粘贴本机目录的完整路径。');
    } finally {
      if (!current.signal.aborted) setPicking(false);
    }
  }

  return (
    <div>
      <label htmlFor={id}>来源文件或目录</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input
          id={id}
          style={{ minWidth: 0, flex: 1 }}
          value={value}
          disabled={disabled || picking}
          placeholder="粘贴本机文件或目录的完整路径"
          onChange={(e) => onChange(e.target.value)}
        />
        {picker && (
          <StudioButton
            type="button"
            disabled={disabled || picking}
            onClick={() => void browse(undefined, true)}
          >
            {picking ? '正在选择…' : '选择目录'}
          </StudioButton>
        )}
      </div>
      {message && <small role="status">{message}</small>}
      {listing && (
        <fieldset disabled={disabled || picking} style={{ minWidth: 0, marginBlock: 6 }}>
          <legend>浏览本机目录</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {listing.crumbs.map((c) => (
              <StudioButton type="button" key={c.path} onClick={() => void browse(c.path)}>
                {c.name}
              </StudioButton>
            ))}
          </div>
          <select
            aria-label="进入子目录"
            value=""
            style={{ width: '100%', marginBlock: 8 }}
            onChange={(e) => {
              if (e.target.value) void browse(e.target.value);
            }}
          >
            <option value="">选择子目录…</option>
            {listing.entries
              .filter((e) => !e.hidden)
              .map((e) => (
                <option value={e.path} key={e.path}>
                  {e.name}
                </option>
              ))}
          </select>
          <small style={{ display: 'block', overflowWrap: 'anywhere' }}>
            {listing.path}
            {listing.truncated ? ' · 仅列出部分目录' : ''}
          </small>
          <StudioButton
            type="button"
            onClick={() => {
              onChange(listing.path);
              setListing(null);
            }}
          >
            使用此目录
          </StudioButton>
          <StudioButton type="button" onClick={() => setListing(null)}>
            收起目录
          </StudioButton>
        </fieldset>
      )}
    </div>
  );
}
