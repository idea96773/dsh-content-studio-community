import { OutboundPolicyError } from '../outbound-address';
import { decodeDocument } from '../library-decoder';
import { readBoundedBytes } from '../outbound-http';

export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const imageMedia = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

async function decodedImage(buffer: Buffer, signal?: AbortSignal) {
  try {
    const { mime } = await decodeDocument('raster', buffer, signal);
    if (!imageMedia.has(mime)) throw new Error('图片格式不支持');
    return { buffer, mime };
  } catch (error) {
    signal?.throwIfAborted();
    throw new OutboundPolicyError(error instanceof Error ? error.message : '无法验证供应商图片');
  }
}

export async function base64Image(encoded: string, signal?: AbortSignal) {
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4)
    throw new OutboundPolicyError('图片超过大小上限或编码无效');
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length > IMAGE_MAX_BYTES) throw new OutboundPolicyError('图片超过大小上限');
  return decodedImage(buffer, signal);
}

export async function remoteImage(response: Response, signal: AbortSignal) {
  const declared = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!declared || !imageMedia.has(declared)) {
    void response.body?.cancel().catch(() => {});
    throw new OutboundPolicyError('图片响应缺少支持的 Content-Type');
  }
  const buffer = await readBoundedBytes(response, IMAGE_MAX_BYTES, { signal });
  const { mime } = await decodedImage(buffer, signal);
  if (mime !== declared) throw new OutboundPolicyError('图片格式与响应类型不一致');
  return { buffer, mime };
}
