import { CREDENTIAL_REFS, IMAGE_PROVIDER_IDS, type ImageProviderId } from '../shared/image-provider-ids';
import { IMAGE_PROVIDER_META } from '../shared/shared-settings';
import { credentialBase } from './outbound-address';
import { DIRECT_WECHAT_API_BASE } from './wechat/egress';

export const sectorCredentialRef = 'WEWRITE_ZHIHU_ACCESS_SECRET';
export const accountWechatRefPattern = /^WEWRITE_WX_[a-f0-9]{32}_wx[a-f0-9]{16}$/;
export function accountWechatRef(account: string, appId: string) {
  const ref = 'WEWRITE_WX_' + account.replace(/^acct_/, '') + '_' + appId;
  if (!accountWechatRefPattern.test(ref)) throw Error('公众号 AppID 或工作账号无效');
  return ref;
}
export interface CredentialTarget {
  purpose: 'zhihu' | 'wechat' | ImageProviderId;
  origin: string;
}
export const zhihuTarget: CredentialTarget = { purpose: 'zhihu', origin: 'https://developer.zhihu.com' };
export function wechatTarget(base?: string): CredentialTarget {
  return { purpose: 'wechat', origin: new URL(credentialBase(base || DIRECT_WECHAT_API_BASE)).origin };
}
export function imageTarget(provider: ImageProviderId, base?: string): CredentialTarget {
  return { purpose: provider, origin: new URL(credentialBase(base || IMAGE_PROVIDER_META[provider].defaultBaseUrl)).origin };
}
export const ownedCredentials = new Map<string, CredentialTarget>([
  [sectorCredentialRef, zhihuTarget], [CREDENTIAL_REFS.wechatSecret, wechatTarget()],
  ...IMAGE_PROVIDER_IDS.map(id => [CREDENTIAL_REFS.image(id), imageTarget(id)] as [string, CredentialTarget]),
]);
export function checkTarget(ref: string, target?: CredentialTarget): CredentialTarget {
  const scoped = accountWechatRefPattern.test(ref);
  const policy = scoped ? wechatTarget() : ownedCredentials.get(ref);
  if (!policy || !target || target.purpose !== policy.purpose ||
      new URL(credentialBase(target.origin)).origin !== target.origin ||
      ((scoped || policy.purpose === 'zhihu' || policy.purpose === 'youchuang') && policy.origin !== target.origin))
    throw Error('凭据引用、用途或接收域名未经授权');
  return target;
}
