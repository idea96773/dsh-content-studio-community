import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

const special = new BlockList();
const exclude = (cidrs: string[], family: 'ipv4' | 'ipv6') => {
  for (const cidr of cidrs) {
    const [address, prefix] = cidr.split('/');
    special.addSubnet(address, Number(prefix), family);
  }
};

// IANA special-use ranges plus multicast and Azure's platform virtual IP.
exclude([
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '168.63.129.16/32', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24',
  '192.52.193.0/24', '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
], 'ipv4');
exclude(['2001::/23', '2001:db8::/32', '2002::/16', '2620:4f:8000::/48', '3fff::/20'], 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export class OutboundPolicyError extends Error {}

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !special.check(address, 'ipv4');
  return isIP(address) === 6 && !address.includes('%') && globalV6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

export function outboundUrl(raw: string, base?: URL): URL {
  let url;
  try { url = new URL(raw, base); } catch { throw new OutboundPolicyError('出站地址格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new OutboundPolicyError('出站地址仅支持无用户信息的 HTTP(S) URL');
  url.hash = '';
  return url;
}

export type LookupAddresses = (host: string) => Promise<readonly { address: string; family: number }[]>;

export async function publicPeer(url: URL, resolve: LookupAddresses = host => lookup(host, { all: true, hints: 0 })) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const name = host.replace(/\.$/, '');
  const family = isIP(host);
  if (!family && (!name.includes('.') || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(name)))
    throw new OutboundPolicyError('出站策略拒绝本地名称');
  const answers = family ? [{ address: host, family }] : await resolve(host);
  if (!answers.length || answers.some(result => isIP(result.address) !== result.family || !publicAddress(result.address)))
    throw new OutboundPolicyError('出站策略要求目标的全部地址均为公网单播地址');
  return answers[0].address;
}

/** The operator-selected API origin is authorized to receive credentials. Keep credentials inside TLS. */
export function credentialBase(raw: string): string {
  const url = outboundUrl(raw);
  if (url.protocol !== 'https:' || url.search || raw.includes('#'))
    throw new OutboundPolicyError('凭据接口要求无查询参数和片段的 HTTPS 基址');
  return url.href.replace(/\/+$/, '');
}
