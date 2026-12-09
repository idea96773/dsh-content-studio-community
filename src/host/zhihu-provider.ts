import { z } from 'zod';
import { pools, type Pool, type Quota, type Quotas, type SectorQuery } from '../shared/sector-discovery';
import { publicFetch, readBoundedBytes } from './outbound-http';
import { OutboundPolicyError } from './outbound-address';

const free = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const quotaRow = z.object({ APIID: z.string(), TotalQuota: free, TotalUsed: free, RemainingQuota: free });
export function quotas(data: unknown): Quotas {
  function one(id: Pool): Quota | null {
    if (!Array.isArray(data)) return null;
    const rows = data.filter((r) => r?.APIID === id);
    const row = quotaRow.safeParse(rows[0]);
    if (rows.length !== 1 || !row.success) return null;
    const { TotalQuota: total, TotalUsed: used, RemainingQuota: remaining } = row.data;
    return used <= total && remaining === total - used ? { total, used, remaining } : null;
  }
  return {
    zhihu_search: one('zhihu_search'),
    global_search: one('global_search'),
    question_discovery: one('question_discovery'),
  };
}
export function searchParams(q: SectorQuery, end: number) {
  const params = new URLSearchParams({ Query: q.query, Count: String(q.count) });
  const start = end - q.days * 86400;
  if (q.source === 'global_search') {
    const clauses: string[] = [];
    if (q.host === 'toutiao.com') clauses.push('(host=="toutiao.com" OR host=="www.toutiao.com")');
    else if (q.host !== 'all') clauses.push('host=="' + q.host + '"');
    if (q.days) clauses.push('publish_time>=' + start, 'publish_time<=' + end);
    if (clauses.length) params.set('Filter', clauses.join(' AND '));
    params.set('SearchDB', 'all');
  } else if (q.days)
    params.set(
      'SortBy',
      'CreateTime:' + (q.sort === 'created' ? 'desc' : 'none') + ':(' + start + ',' + end + ')',
    );
  else if (q.sort !== 'relevance')
    params.set(
      'SortBy',
      (
        { votes: 'VoteUpCount', comments: 'CommentCount', edited: 'EditTime', created: 'CreateTime' } as const
      )[q.sort] + ':desc',
    );
  return params;
}
type Endpoint = 'quota' | 'question_answers' | SectorQuery['source'];
export class ZhihuProvider {
  constructor(private readonly send: typeof publicFetch = publicFetch) {}
  private async get(endpoint: Endpoint, params: URLSearchParams, secret: string): Promise<unknown> {
    const url = new URL(
      endpoint === 'quota' ? '/api/v1/quota' : '/api/v1/content/' + endpoint,
      'https://developer.zhihu.com',
    );
    url.search = params.toString();
    const signal = AbortSignal.timeout(12000);
    let response: Response, envelope: unknown;
    try {
      response = await this.send(url, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: {
          Authorization: 'Bearer ' + secret,
          'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      });
      const bytes = await readBoundedBytes(response, 2 * 1024 * 1024, { signal });
      try {
        envelope = JSON.parse(bytes.toString('utf8'));
      } catch {
        envelope = null;
      }
    } catch (e) {
      if (e instanceof OutboundPolicyError) throw Error('AUD-09 已拦截知乎官方地址，请检查公网 DNS');
      throw Error(signal.aborted ? '知乎请求超时' : '知乎网络或响应格式异常');
    }
    const body = z.object({ Code: z.number().int(), Data: z.unknown().optional() }).safeParse(envelope);
    const code = body.success ? body.data.Code : null;
    if (response.status === 401 || response.status === 403 || code === 20001)
      throw Error('知乎鉴权或接口权限不足');
    if (response.status === 429 || code === 30001) throw Error('知乎限流或当日额度不足');
    if (!response.ok || !body.success || code !== 0)
      throw Error('知乎接口未成功，HTTP ' + response.status + '，业务码 ' + (code ?? '未知'));
    return body.data.Data;
  }
  async quota(secret: string) {
    return quotas(await this.get('quota', new URLSearchParams({ APIIDs: pools.join(',') }), secret));
  }
  async answers(params: URLSearchParams, secret: string) {
    const data = await this.get('question_answers', params, secret);
    const result = z
      .object({ Items: z.array(z.record(z.string(), z.unknown())).max(50), Paging: z.unknown().optional() })
      .parse(data);
    const total = z.object({ Totals: free }).safeParse(result.Paging);
    return { items: result.Items, total: total.success ? total.data.Totals : null };
  }
  async items(endpoint: Exclude<Endpoint, 'quota'>, params: URLSearchParams, secret: string) {
    const data = await this.get(endpoint, params, secret);
    return z.object({ Items: z.array(z.record(z.string(), z.unknown())).max(50) }).parse(data).Items;
  }
}
