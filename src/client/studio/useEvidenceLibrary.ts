import { useEffect, useState } from 'react';
import type { LibraryDetail, LibraryItem, LibraryList } from '@/shared/library';
import { evidenceParagraphs, type EvidenceRef } from '@/shared/medical-evidence';
import type { WewriteRpc } from '../lib/rpc';

export async function paragraphFingerprint(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function sourceKey(id: string, version?: number) {
  return id + '/' + (version ?? 'latest');
}
type Original = { detail: LibraryDetail; paragraphs: string[]; fingerprints: Record<number, string> };
type Sources = { key: string; items: LibraryItem[]; originals: Record<string, Original>; error?: string };

// Keep original text only in the open review. Recheck both the directory and the exact version.
export function useEvidenceLibrary(rpc: WewriteRpc, account: string, refs: EvidenceRef[], picker: string | undefined, refresh: string) {
  const [epoch, setEpoch] = useState(0);
  const [snapshot, setSnapshot] = useState<Sources>();
  const request = JSON.stringify({ refs, picker });
  const key = JSON.stringify([account, request, epoch, refresh]);
  useEffect(() => {
    const invalidate = () => { setSnapshot(undefined); setEpoch(v => v + 1); };
    const visibility = () => { if (!document.hidden) invalidate(); };
    window.addEventListener('focus', invalidate);
    document.addEventListener('visibilitychange', visibility);
    const timer = window.setInterval(invalidate, 15000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', invalidate);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  useEffect(() => {
    setSnapshot(undefined);
    const { refs, picker } = JSON.parse(request) as { refs: EvidenceRef[]; picker?: string };
    if (!refs.length && picker === undefined) return;
    const abort = new AbortController();
    const read = async () => {
      const list = await rpc.call<LibraryList>('library/list', { account_id: account }, abort.signal);
      abort.signal.throwIfAborted();
      const items = list.items.filter(item => item.rights.local && item.latestVersion > 0);
      const targets = new Map<string, { id: string; version?: number; anchors: number[] }>();
      for (const ref of refs) {
        const id = sourceKey(ref.id, ref.version);
        const target = targets.get(id) ?? { id: ref.id, version: ref.version, anchors: [] };
        target.anchors.push(ref.paragraph);
        targets.set(id, target);
      }
      if (picker) targets.set(sourceKey(picker), { id: picker, anchors: [] });
      const originals: Record<string, Original> = {};
      await Promise.all([...targets.entries()].map(async ([key, target]) => {
        const item = items.find(item => item.id === target.id);
        if (!item) return;
        try {
          const version = target.version ?? item.latestVersion;
          const detail = await rpc.call<LibraryDetail>('library/read', { account_id: account, id: item.id, version }, abort.signal);
          if (!detail.rights.local || detail.id !== item.id || detail.version !== version ||
              detail.revision !== item.revision || detail.latestVersion !== item.latestVersion) return;
          const paragraphs = evidenceParagraphs(detail.text);
          const fingerprints: Record<number, string> = {};
          for (const n of target.anchors) if (paragraphs[n-1]) fingerprints[n] = await paragraphFingerprint(paragraphs[n-1]);
          originals[key] = { detail, paragraphs, fingerprints };
        } catch { /* Hide missing, revoked or unreadable versions. Other sources remain independently reviewable. */ }
      }));
      if (!abort.signal.aborted) setSnapshot({ key, items, originals });
    };
    void read().catch(() => {
      if (!abort.signal.aborted) setSnapshot({ key, items: [], originals: {}, error: '暂时无法核实资料查阅权限，原件已隐藏。' });
    });
    return () => abort.abort();
  }, [account, rpc, request, key]);
  return snapshot?.key === key ? snapshot : undefined;
}
