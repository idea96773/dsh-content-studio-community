import { useEffect, useState } from 'react';
import type { WewriteRpc } from '../lib/rpc';

// Tag each response with the exact search or document request that produced it.
// Transports may still resolve after abort or after the account's view unmounts.
export function usePeerRead<T>(rpc: WewriteRpc, method: string, payload: object, refresh: number) {
  const key = JSON.stringify(payload);
  const [result, setResult] = useState<{ key: string; value?: T; error?: string } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    void rpc.call<T>(method, JSON.parse(key), request.signal).then(value => {
      if (!request.signal.aborted) setResult({ key, value });
    }).catch(e => {
      if (!request.signal.aborted) setResult({ key, error: e instanceof Error ? e.message : String(e) });
    });
    return () => request.abort();
  }, [rpc, method, key, refresh]);
  return result?.key === key ? result : null;
}
