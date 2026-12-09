import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export function ManuscriptConfirm({ title, children, applyLabel, busy, onCancel, onApply }: {
  title: string; children: ReactNode; applyLabel: string; busy: boolean; onCancel(): void; onApply(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} className="ms-history-dialog" aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}>
    <h2>{title}</h2><p>{children}</p>
    <footer><button type="button" autoFocus disabled={busy} onClick={onCancel}>取消</button>
      <button type="button" className="ms-history-primary" disabled={busy} onClick={onApply}>{busy ? '处理中…' : applyLabel}</button>
    </footer>
  </dialog>;
}
