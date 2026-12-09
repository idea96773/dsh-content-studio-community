/**
 * 微信出口模式（ADR-007）：direct（用户 IP 已在白名单）| proxy（自托管 relay base URL）。
 * apiBaseUrl 是唯一出口缝——AC-2 要求全部微信调用统一走该 URL，无混合直连路径。
 */

import { credentialBase } from '../outbound-address';

export const DIRECT_WECHAT_API_BASE = 'https://api.weixin.qq.com';

export type EgressMode = 'direct' | 'proxy';

/** Preserve the configured relay path prefix for every API call. */
export function resolveApiBaseUrl(raw: string | undefined): string {
  return credentialBase(raw?.trim() || DIRECT_WECHAT_API_BASE);
}

export function egressMode(baseUrl: string): EgressMode {
  const normalized = baseUrl.replace(/\/+$/, '').toLowerCase();
  return normalized === DIRECT_WECHAT_API_BASE ? 'direct' : 'proxy';
}

export interface EgressInfo {
  readonly mode: EgressMode;
  readonly baseUrl: string;
}

export function describeEgress(raw: string | undefined): EgressInfo {
  const baseUrl = resolveApiBaseUrl(raw);
  return { mode: egressMode(baseUrl), baseUrl };
}
