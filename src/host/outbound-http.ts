import { request as httpRequest } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { Readable, Transform, pipeline } from 'node:stream';
import { checkServerIdentity } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { outboundUrl, OutboundPolicyError, publicPeer, type LookupAddresses } from './outbound-address';

export { readBoundedBytes } from './outbound-body';

const MAX_REDIRECTS = 3;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const downloadHeaders = new Set(['accept', 'user-agent', 'accept-language']);

export function pinnedRequestOptions(url: URL, peer: string, request: Request): RequestOptions {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return {
    hostname: peer, port: url.port || undefined, path: url.pathname + url.search, method: request.method,
    agent: false, signal: request.signal,
    headers: { ...Object.fromEntries(request.headers), host: url.host, 'accept-encoding': 'identity' },
    ...(url.protocol === 'https:' && {
      servername: isIP(host) ? '' : host,
      rejectUnauthorized: true, checkServerIdentity: (_server: string, cert) => checkServerIdentity(host, cert),
    }),
  };
}

// The socket connects to the validated numeric IP, while Host, SNI and certificate checks use the original name.
async function sendPinned(url: URL, peer: string, request: Request): Promise<Response> {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  // Our callers supply finite JSON or multipart uploads; using Request also serializes the FormData boundary.
  const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
  request.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const options = pinnedRequestOptions(url, peer, request);
    const req = send(options, incoming => {
      try {
        const headers = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2)
          headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
        const status = incoming.statusCode ?? 0;
        if (status === 204 || status === 205 || status === 304 || request.method === 'HEAD') {
          incoming.destroy();
          resolve(new Response(null, { status, headers }));
          return;
        }
        let stream: Readable = incoming;
        const coding = headers.get('content-encoding')?.toLowerCase().trim();
        if (coding && coding !== 'identity') {
          const encodings = { gzip: createGunzip, br: createBrotliDecompress, deflate: createInflate };
          const decode = Object.hasOwn(encodings, coding) ? encodings[coding as keyof typeof encodings] : undefined;
          if (!decode) throw new OutboundPolicyError('出站响应含不支持的内容编码');
          const mime = headers.get('content-type')?.toLowerCase() ?? '';
          const wireLimit = (mime.startsWith('image/') ? 8 : mime.startsWith('text/html') ? 2 : 32) * 1024 * 1024;
          let transferred = 0;
          const limit = new Transform({ transform(chunk, _encoding, callback) {
            transferred += chunk.length;
            if (transferred > wireLimit) callback(new OutboundPolicyError('压缩响应超过大小上限'));
            else callback(null, chunk);
          } });
          if (Number(headers.get('content-length')) > wireLimit) throw new OutboundPolicyError('压缩响应超过大小上限');
          stream = pipeline(incoming, limit, decode(), () => { /* errors also reach the response reader */ });
          headers.delete('content-length');
          headers.delete('content-encoding');
        }
        const web = Readable.toWeb(stream, { strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength } });
        resolve(new Response(web as ReadableStream<Uint8Array>, { status, headers }));
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    req.on('error', error => reject(request.signal.aborted ? request.signal.reason : error));
    req.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error('出站请求禁止协议升级')); });
    req.end(body);
  });
}

type PinnedSender = typeof sendPinned;

function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener('abort', aborted, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

export function createPublicFetch(deps: { resolve?: LookupAddresses; send?: PinnedSender } = {}): typeof fetch {
  return async (input, init) => {
    let url = outboundUrl(input instanceof Request ? input.url : String(input));
    const first = new Request(input, init);
    const signal = AbortSignal.any([first.signal, AbortSignal.timeout(120_000)]);
    let request = new Request(first, { signal });
    for (let hop = 0; ; hop++) {
      signal.throwIfAborted();
      const peer = await untilAbort(publicPeer(url, deps.resolve), signal);
      signal.throwIfAborted();
      const response = await (deps.send ?? sendPinned)(url, peer, request);
      if (!redirectStatuses.has(response.status) || !response.headers.has('location')) return response;
      if (request.redirect === 'manual') return response;
      void response.body?.cancel().catch(() => {});
      // Only anonymous GET/HEAD downloads can move; authenticated endpoint calls set redirect:error explicitly.
      if (request.redirect === 'error' || hop >= MAX_REDIRECTS || !['GET', 'HEAD'].includes(request.method)
        || [...request.headers.keys()].some(name => !downloadHeaders.has(name)))
        throw new OutboundPolicyError('出站请求不允许此次重定向');
      const next = outboundUrl(response.headers.get('location')!, url);
      if (url.protocol === 'https:' && next.protocol !== 'https:') throw new OutboundPolicyError('出站重定向禁止降级到 HTTP');
      url = next;
      request = new Request(url, { method: request.method, headers: request.headers, signal });
    }
  };
}

export const publicFetch = createPublicFetch();
