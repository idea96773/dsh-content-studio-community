/**
 * 供应商共享传输层：POST + 统一响应解析 + 错误分类 + 魔数嗅探。
 * 响应协议统一支持 {data:[{b64_json}]} 与 {data:[{url}]} 双形态（源脚本 image_gen.mjs 先例，
 * QA 契约 §7.2-8）；各家远端形状差异由 adapter 归一到本层。
 * API 及下载各自限制响应大小。下载 GET 仅携带取消信号。
 */

import { credentialBase, OutboundPolicyError } from '../outbound-address';
import { publicFetch, readBoundedBytes } from '../outbound-http';
import { base64Image, LocalImageError, remoteImage } from './image-response';
import { redactLogText, truncateMessage } from '../redaction';
import { ImageProviderError, type ImageGenRequest, type ImageGenResult, type ImageProvider, type ResolvedProviderConfig } from './types';
import type { ImageProviderId } from '../../shared/image-provider-ids';

export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

function classifyStatus(status: number): { code: 'AUTH' | 'RATE_LIMIT' | 'PROVIDER'; retryable: boolean } {
  if (status === 401 || status === 403) return { code: 'AUTH', retryable: false };
  if (status === 429) return { code: 'RATE_LIMIT', retryable: true };
  return { code: 'PROVIDER', retryable: true };
}

interface TransportInput {
  readonly providerId: ImageProviderId;
  readonly apiKey?: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly req: ImageGenRequest;
  /** 响应里的 images[].url 形态需要二次拉取时走 GET。 */
  readonly resultModel: string;
  readonly fetchImpl?: typeof fetch;
}

interface NormalizedItem {
  readonly b64_json?: string;
  readonly url?: string;
  readonly original_url?: string;
}

async function readImageBytes(
  providerId: ImageProviderId,
  url: string,
  req: ImageGenRequest,
  fetchImpl: typeof fetch,
): Promise<{ buffer: Buffer; mime: string }> {
  const deadline = AbortSignal.timeout(15_000);
  const signal = req.signal ? AbortSignal.any([req.signal, deadline]) : deadline;
  const response = await fetchImpl(url, { method: 'GET', signal });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const { code, retryable } = classifyStatus(response.status);
    throw new ImageProviderError({
      providerId,
      code,
      retryable,
      message: `图片下载返回 HTTP ${response.status}`,
    });
  }
  // Stop charging download time against local decoding. User cancellation covers both.
  return remoteImage(response, req.signal, signal);
}

export async function postJsonImages(input: TransportInput): Promise<ImageGenResult> {
  const { providerId, req } = input;
  const fetchImpl = input.fetchImpl ?? publicFetch;
  const diagnostic = (text: string) => truncateMessage(redactLogText(text, [input.apiKey ?? '']));
  let response: Response;
  try {
    response = await fetchImpl(input.url, {
      method: 'POST', redirect: 'error',
      headers: { ...input.headers },
      body: JSON.stringify(input.body),
      signal: req.signal,
    });
  } catch (error) {
    if (error instanceof OutboundPolicyError)
      throw new ImageProviderError({ providerId, code: 'PROVIDER', retryable: false, message: error.message });
    if (req.signal?.aborted || (error instanceof Error && error.name === 'TimeoutError')) {
      throw new ImageProviderError({ providerId, code: 'TIMEOUT', message: '请求已中止' });
    }
    throw new ImageProviderError({
      providerId,
      code: 'NETWORK',
      message: diagnostic(error instanceof Error ? error.message : String(error ?? '网络异常')),
    });
  }
  if (!response.ok) {
    const { code, retryable } = classifyStatus(response.status);
    let detail = '';
    try {
      const payload = JSON.parse((await readBoundedBytes(response, 64 * 1024, { signal: req.signal })).toString('utf8'));
      detail = payload?.error?.message ?? '';
    } catch {
      detail = '';
    }
    throw new ImageProviderError({
      providerId,
      code,
      retryable,
      message: diagnostic(`HTTP ${response.status}${detail ? ` ${detail}` : ''}`),
    });
  }
  let payload: { data?: NormalizedItem[]; candidates?: {content?: {parts?: {inlineData?: {data?: string}}[]}}[] };
  try {
    const bytes = await readBoundedBytes(response, 32 * 1024 * 1024, { signal: req.signal });
    payload = JSON.parse(bytes.toString('utf8')) as typeof payload;
  } catch (error) {
    if (error instanceof OutboundPolicyError) throw new ImageProviderError({ providerId, code: 'PROVIDER', retryable: false, message: error.message });
    throw new ImageProviderError({ providerId, code: 'PROVIDER', message: '供应商返回了非 JSON 响应' });
  }
  const items = providerId === 'gemini' && Array.isArray(payload?.candidates)
    ? payload.candidates[0]?.content?.parts?.filter(part => typeof part?.inlineData?.data === 'string')
      .map((part): NormalizedItem => ({b64_json:part.inlineData!.data!}))
    : payload?.data;
  if (!Array.isArray(items) || items.length === 0) {
    throw new ImageProviderError({ providerId, code: 'PROVIDER', message: '响应缺少 data 数组或为空' });
  }
  const images = [];
  for (const item of items.slice(0, Math.max(1, req.n))) {
    try {
      if (item?.b64_json) images.push(await base64Image(item.b64_json, req.signal));
      else if (providerId === 'youchuang' && item?.original_url) {
        try { images.push(await readImageBytes(providerId, item.original_url, req, fetchImpl)); }
        catch (error) {
          req.signal?.throwIfAborted();
          if (error instanceof LocalImageError || !item.url || item.url === item.original_url) throw error;
          images.push(await readImageBytes(providerId, item.url, req, fetchImpl));
        }
      }
      else if (item?.url) images.push(await readImageBytes(providerId, item.url, req, fetchImpl));
    } catch (error) {
      if (error instanceof ImageProviderError || error instanceof LocalImageError) throw error;
      if (error instanceof OutboundPolicyError)
        throw new ImageProviderError({ providerId, code: 'PROVIDER', retryable: false, message: error.message });
      const timedOut = req.signal?.aborted || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name));
      throw new ImageProviderError({ providerId, code: timedOut ? 'TIMEOUT' : 'NETWORK', message: diagnostic(String(error)) });
    }
  }
  if (!images.length) {
    throw new ImageProviderError({ providerId, code: 'PROVIDER', message: '响应图片条目既无 b64_json 也无 url' });
  }
  return { images, model: input.resultModel };
}

/** 单家 provider 的声明式定义——9 家实现共用本工厂，差异只在 endpoint/headers/body。 */
export interface ProviderDeclaration {
  readonly id: ImageProviderId;
  readonly defaultBaseUrl: string;
  readonly defaultModel: string;
  endpoint(req: ImageGenRequest, cfg: ResolvedProviderConfig): { path: string; query?: string };
  headers(cfg: ResolvedProviderConfig): Record<string, string>;
  body(req: ImageGenRequest, model: string): Record<string, unknown>;
}

export function declareProvider(declaration: ProviderDeclaration, fetchImpl?: typeof fetch): ImageProvider {
  return {
    id: declaration.id,
    async generate(req, cfg) {
      const model = cfg.model ?? declaration.defaultModel;
      const { path, query } = declaration.endpoint(req, cfg);
      let base: string;
      try { base = credentialBase(cfg.baseUrl ?? declaration.defaultBaseUrl); }
      catch { throw new ImageProviderError({ providerId: declaration.id, code: 'PROVIDER', retryable: false, message: '图片 API 基址必须是无用户信息、查询和片段的 HTTPS 地址' }); }
      const url = `${joinUrl(base, path)}${query ?? ''}`;
      return postJsonImages({
        providerId: declaration.id,
        apiKey: cfg.apiKey,
        url,
        headers: declaration.headers(cfg),
        body: declaration.body(req, model),
        req,
        resultModel: model,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
    },
  };
}
