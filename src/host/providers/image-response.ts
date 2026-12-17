import { OutboundPolicyError } from '../outbound-address';
import { decodeDocument, DecoderTimeout, DecoderUnavailable } from '../library-decoder';
import { WewriteServiceError } from '../service-errors';
import { readBoundedBytes } from '../outbound-http';

export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const imageMedia = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

// Exercise the actual isolated Python/Pillow worker before sending a metered request.
const probe = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
export class LocalImageError extends WewriteServiceError {
  constructor(message: string, readonly beforeRequest = false) { super('image-local-decoder', message); }
}
export async function checkImageDecoder(signal?: AbortSignal) {
  try {
    const result = await decodeDocument('raster', probe, signal);
    if (result.mime !== 'image/png' || result.width !== 1 || result.height !== 1)
      throw new DecoderUnavailable('本机图片解码自检结果异常');
  } catch (error) {
    signal?.throwIfAborted();
    const reason = error instanceof DecoderUnavailable ? error.message : '本机图片解码自检失败，请检查 Python 和 Pillow';
    throw new LocalImageError(`${reason}。本次未发送生图请求。`, true);
  }
}

async function decodedImage(buffer: Buffer, signal?: AbortSignal) {
  try {
    // Retry only the bounded local process, using the same bytes. Never repeat the POST.
    const { mime } = await decodeDocument('raster', buffer, signal).catch(error => {
      signal?.throwIfAborted();
      if (!(error instanceof DecoderTimeout)) throw error;
      return decodeDocument('raster', buffer, signal);
    });
    if (!imageMedia.has(mime)) throw new Error('图片格式不支持');
    return { buffer, mime };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof DecoderUnavailable)
      throw new LocalImageError(`已收到图片数据，但${error.message}。可能已计费，请先核对供应商记录，避免重复生成。`);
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

export async function remoteImage(response: Response, signal?: AbortSignal, downloadSignal = signal) {
  const declared = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!declared || !imageMedia.has(declared)) {
    void response.body?.cancel().catch(() => {});
    throw new OutboundPolicyError('图片响应缺少支持的 Content-Type');
  }
  const buffer = await readBoundedBytes(response, IMAGE_MAX_BYTES, { signal:downloadSignal });
  const { mime } = await decodedImage(buffer, signal);
  if (mime !== declared) throw new OutboundPolicyError('图片格式与响应类型不一致');
  return { buffer, mime };
}
