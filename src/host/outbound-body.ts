import { OutboundPolicyError } from './outbound-address';

export async function readBoundedBytes(
  response: Response, maximum: number, options: { truncate?: boolean; signal?: AbortSignal } = {},
): Promise<Buffer> {
  if (!response.body) throw new OutboundPolicyError('出站响应缺少可限流读取的正文');
  const reader = response.body.getReader();
  const { signal, truncate = false } = options;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  const chunks: Buffer[] = [];
  let total = 0;
  let used = 0;
  try {
    signal?.throwIfAborted();
    if (!truncate && Number(response.headers.get('content-length')) > maximum)
      throw new OutboundPolicyError('出站响应超过大小上限');
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      const take = Math.min(value.byteLength, maximum - total);
      if (!truncate && take < value.byteLength) throw new OutboundPolicyError('出站响应超过大小上限');
      // Fixed-size slabs bound allocation overhead even for streams of one-byte chunks.
      let offset = 0;
      while (offset < take) {
        let slab = chunks.at(-1);
        if (!slab || used === slab.length) {
          slab = Buffer.allocUnsafe(Math.min(64 * 1024, maximum - total));
          chunks.push(slab);
          used = 0;
        }
        const count = Math.min(take - offset, slab.length - used);
        slab.set(value.subarray(offset, offset + count), used);
        used += count;
        total += count;
        offset += count;
      }
      if (truncate && total === maximum) {
        cancel();
        break;
      }
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}
