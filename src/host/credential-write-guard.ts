import { createHmac, randomBytes } from 'node:crypto';
import { registerCredentialDetector } from '../shared/redaction';
import type { StorageDomainHandle, StorageDomainService } from './platform';

// Index the first few code units to avoid hashing every possible substring of a manuscript.
// Confirm every match using a process-keyed digest; keep no usable credential in the index.
const salt = randomBytes(32);
interface Fingerprint {width:number; hash:number; length:number; mac:string; salt:string}
const index = new Map<number, Map<number, Map<string,Fingerprint>>>();
const digest = (value:string, key:Buffer) => createHmac('sha256',key).update(value).digest('hex');
function prefixHash(text: string, width: number) {
  let hash = 0;
  for (let i = 0; i < width; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) >>> 0;
  return hash;
}
export function registerFingerprints(records: Fingerprint[]) {
  if (!Array.isArray(records) || records.length < 1 || records.length > 3) throw Error('凭据写入保护记录损坏');
  for (const item of records) {
    if (!Number.isInteger(item.length) || item.length < 1 || item.length > 50000 ||
        item.width !== Math.min(8,item.length) || !Number.isInteger(item.hash) ||
        !/^[a-f0-9]{64}$/.test(item.mac) || !/^[a-f0-9]{64}$/.test(item.salt)) throw Error('凭据写入保护记录无效');
    const buckets = index.get(item.width) ?? new Map<number,Map<string,Fingerprint>>();
    const candidates = buckets.get(item.hash) ?? new Map<string,Fingerprint>();
    candidates.set(item.mac,item); buckets.set(item.hash,candidates); index.set(item.width,buckets);
  }
}
export function rememberCredential(value: string) {
  const forms = new Set([value, encodeURIComponent(value), new URLSearchParams({v:value}).toString().slice(2)]);
  const records = [...forms].map(form => {
    const width = Math.min(8, form.length);
    return {width,hash:prefixHash(form,width),length:form.length,mac:digest(form,salt),salt:salt.toString('hex')};
  });
  registerFingerprints(records); return records;
}
export function containsCredential(text: string) {
  for (const [width, buckets] of index) {
    if (text.length < width) continue;
    let power = 1;
    for (let i = 1; i < width; i++) power = Math.imul(power, 31);
    let hash = prefixHash(text, width);
    for (let pos = 0; pos <= text.length - width; pos++) {
      const candidates = buckets.get(hash);
      if (candidates) for (const item of candidates.values()) {
        if (pos + item.length <= text.length &&
            digest(text.slice(pos,pos + item.length),Buffer.from(item.salt,'hex')) === item.mac) return true;
      }
      hash = (Math.imul(hash - Math.imul(text.charCodeAt(pos), power), 31) + text.charCodeAt(pos + width)) >>> 0;
    }
  }
  return false;
}
registerCredentialDetector(containsCredential);
const field = /^(?:apiKey|appSecret|accessSecret|clientSecret|secret|privateKey|accessToken|refreshToken|authorization|cookie|password|WEWRITE_(?:IMG_.+|WECHAT_SECRET|ZHIHU_ACCESS_SECRET))$/i;
const material = /dsh-(?:owned|sector)-dpapi-v1:|\b(?:Bearer\s+[^\s]+|sk-[\w-]{12,}|r8_[\w-]{12,}|AIza[\w-]{20,})/i;
export function assertBusinessData(value: unknown): void {
  const deny = () => { throw Error('业务数据含凭据材料，已取消保存'); };
  if (typeof value === 'string' && (material.test(value) || containsCredential(value))) deny();
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if ((field.test(key.replace(/[-_]/g, '')) || field.test(key)) && child) deny();
      if (containsCredential(key)) deny();
      assertBusinessData(child);
    }
  }
}
function protectDomain(domain: StorageDomainHandle): StorageDomainHandle {
  return {
    close: () => domain.close(),
    global: {get: () => domain.global.get(), set: async value => {assertBusinessData(value); await domain.global.set(value);}},
    table(name) {
      const raw = domain.table(name);
      return {get size() { return raw.size; }, get: key => raw.get(key), keys: () => raw.keys(),
        entries: () => raw.entries(), delete: key => raw.delete(key),
        put: async (key,value) => {assertBusinessData([key,value]); await raw.put(key,value);},
        update: (key,patch) => raw.update(key, old => {
          const next = patch(structuredClone(old)); assertBusinessData([key,next]); return next;
        }),
      };
    },
  };
}
export function protectDomains(domains: StorageDomainService): StorageDomainService {
  return { open: async spec => protectDomain(await domains.open(spec)) };
}
