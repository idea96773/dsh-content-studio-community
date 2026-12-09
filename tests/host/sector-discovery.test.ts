import { describe, it, expect, vi } from 'vitest';
import { OwnedCredentials } from '@/host/owned-credentials';
import { dpapi } from '@/host/windows-credential-codec';
import { SectorCredential } from '@/host/sector-credential';
import { SectorDiscovery } from '@/host/sector-discovery';
import { ZhihuProvider, searchParams, quotas } from '@/host/zhihu-provider';
import { sectorResults, questionSamples } from '@/host/sector-results';
import { querySpec, pools, type SectorQuery } from '@/shared/sector-discovery';
import { templates } from '@/shared/sector-profile';
import { makeCredentials, MemoryDomain } from './service-harness';
const account = 'acct_' + 'a'.repeat(32),
  other = 'acct_' + 'b'.repeat(32);
const q: SectorQuery = {
  source: 'global_search',
  query: '独立书店',
  host: 'toutiao.com',
  days: 7,
  sort: 'relevance',
  count: 5,
};
const input = { account_id: account, query: q, exclusive: true, displayAuthorized: true };
const item = {
  Title: '合成测试',
  Summary: '书评示例词，涉及盗版',
  Url: 'https://www.toutiao.com/article/123/',
  CommentCount: 10,
};
function harness(active: (account: string) => void = () => {}, now = () => Date.UTC(2026, 11, 6, 3)) {
  const domain = new MemoryDomain(),
    creds = makeCredentials(),
    provider = new ZhihuProvider();
  const total = 8;
  let used = 0;
  let delay = false;
  vi.spyOn(provider, 'quota').mockImplementation(async () =>
    quotas(
      pools.map((APIID) => ({
        APIID,
        TotalQuota: total,
        TotalUsed: APIID === 'global_search' ? used : 0,
        RemainingQuota: total - (APIID === 'global_search' ? used : 0),
      })),
    ),
  );
  const send = vi.spyOn(provider, 'items').mockImplementation(async () => {
    if (!delay) used++;
    return [item, item];
  });
  const open = () =>
    new SectorDiscovery(
      { open: async () => domain },
      creds.service,
      active,
      provider,
      now,
      new SectorCredential(creds.service),
    );
  const service = open();
  const setup = async () => {
    await service.auth('sector/key', { account_id: account, secret: 'fixture-value' });
    for (const id of [account, other])
      await service.profile('sector/saveProfile', {
        account_id: id,
        profile: templates.medical,
        revision: 0,
      });
  };
  return {
    service,
    setup,
    open,
    send,
    used: (v: number) => {
      used = v;
    },
    delay: () => {
      delay = true;
    },
    domain,
    provider,
  };
}
describe('sector discovery free-only account boundary', () => {
  it.runIf(process.platform === 'win32')(
    'stores a DPAPI envelope and reopens a legacy reference after restart',
    async () => {
      const fixture = 'sample-for-windows-credential-test';
      const ref = 'WEWRITE_ZHIHU_ACCESS_SECRET';
      const sealed = 'dsh-sector-dpapi-v1:' + await dpapi('protect', fixture);
      const raw = makeCredentials({ [ref]: sealed });
      const host = { ...raw.service, describe: () => ({configured:true,source:'file',writable:true}),
        resolve: () => ({value:raw.store.get(ref),source:'file'}) };
      const key = new SectorCredential(new OwnedCredentials(host));
      expect(await key.resolve()).toBe(fixture);
      expect(await new SectorCredential(new OwnedCredentials(host)).resolve()).toBe(fixture);
      expect(raw.calls.set).toEqual([]);
      raw.store.set(ref, fixture);
      await expect(key.resolve()).rejects.toThrow('迁移');
    },
    21000, // Two real Windows processes, each with its own 10 s deadline.
  );
  it('refunds an unsent reservation when the active account changes during storage commit', async () => {
    let current = account;
    let checking = false;
    const h = harness((id) => {
      if (checking && id !== current) throw Error('账号已切换');
    });
    await h.setup();
    checking = true;
    const table = h.domain.table('budget');
    const put = table.put.bind(table);
    vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
      await put(key, value);
      if ((value as { pending: unknown }).pending) current = other;
    });
    await expect(h.service.search('sector/search', input)).rejects.toThrow('账号已切换');
    expect(h.send).not.toHaveBeenCalled();
    expect(table.get('shared')).toMatchObject({ pending: null, attempts: { [account]: 0 } });
    await h.service.close();
  });
  it('discards answer samples that arrive after the source batch expires', async () => {
    let time = Date.UTC(2026, 11, 6, 3);
    const h = harness(undefined, () => time);
    await h.setup();
    h.send.mockResolvedValueOnce([{ Title: '独立书店', Url: 'https://www.zhihu.com/question/12/answer/13' }]);
    const batch = await h.service.search('sector/search', {
      ...input,
      query: { ...q, source: 'zhihu_search', host: 'all' },
    });
    if (!('items' in batch)) throw Error('missing search batch');
    vi.spyOn(h.provider, 'quota').mockResolvedValue(
      quotas(
        pools.map((APIID) => ({
          APIID,
          TotalQuota: 8,
          TotalUsed: APIID === 'zhihu_search' ? 1 : 0,
          RemainingQuota: APIID === 'zhihu_search' ? 7 : 8,
        })),
      ),
    );
    vi.spyOn(h.provider, 'answers').mockImplementation(async () => {
      time += 600001;
      return { items: [], total: null };
    });
    await expect(
      h.service.search('sector/answers', {
        account_id: account,
        id: batch.items[0].id,
        exclusive: true,
        displayAuthorized: true,
      }),
    ).rejects.toThrow('过期');
    await h.service.close();
  });
  it('uses the official host expression and rejects unsupported combinations', () => {
    expect(searchParams(q, 700000).get('Filter')).toBe(
      '(host=="toutiao.com" OR host=="www.toutiao.com") AND publish_time>=95200 AND publish_time<=700000',
    );
    expect(querySpec.safeParse({ ...q, source: 'zhihu_search', count: 20 }).success).toBe(false);
    expect(querySpec.safeParse({ ...q, host: 'evil.invalid' }).success).toBe(false);
    expect(
      searchParams({ ...q, host: 'all', source: 'zhihu_search', days: 0, sort: 'votes' }, 700000).get(
        'SortBy',
      ),
    ).toBe('VoteUpCount:desc');
  });
  it('declines ambiguous pools, missing counts and incompatible arithmetic', () => {
    const r = { APIID: 'global_search', TotalQuota: 9, TotalUsed: 1, RemainingQuota: 8 };
    for (const rows of [[], [r, r], [{ ...r, RemainingQuota: 7 }]])
      expect(quotas(rows).global_search).toBeNull();
  });
  it('retains missing metrics as null, explains omissions, and checks answer provenance', () => {
    const result = sectorResults(
      [
        item,
        item,
        { ...item, Url: 'http://localhost/admin' },
        { ...item, Title: '招商' },
        { ...item, Summary: '天气预报' },
        { ...item, Title: '联系电话' },
      ],
      q,
      templates.medical,
      1000,
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      published: null,
      votes: null,
      comments: null,
      hits: ['书评'],
    });
    expect(Object.values(result.excluded).reduce((a, b) => a + b, 0)).toBe(5);
    expect(
      questionSamples(
        [{ Summary: '合成研究摘要', Url: 'https://www.zhihu.com/question/1/answer/2' }],
        'https://www.zhihu.com/question/9',
      ),
    ).toEqual([]);
  });
  it('reserves before transport, shares the lock across accounts, and settles a delayed counter after restart', async () => {
    const h = harness();
    await h.setup();
    h.delay();
    const results = await Promise.allSettled([
      h.service.search('sector/search', input),
      h.service.search('sector/search', { ...input, account_id: other }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(h.send).toHaveBeenCalledTimes(1);
    await h.service.close();
    const restarted = h.open();
    await expect(restarted.search('sector/search', input)).rejects.toThrow('待对账');
    h.used(1);
    expect(await restarted.auth('sector/quota', { account_id: account })).toMatchObject({
      pending: null,
      spent: 1,
    });
    expect(JSON.stringify([...h.domain.table('budget').entries()])).not.toContain(item.Title);
    await restarted.close();
  });
  it('enforces authorization, daily budget, reserve margin and external-consumption freeze', async () => {
    const h = harness();
    await h.setup();
    await expect(h.service.search('sector/search', { ...input, exclusive: false })).rejects.toThrow();
    await expect(h.service.search('sector/search', { ...input, displayAuthorized: false })).rejects.toThrow();
    h.used(7);
    await expect(h.service.search('sector/search', input)).rejects.toThrow('保留');
    h.used(8);
    await expect(h.service.search('sector/search', input)).rejects.toThrow('额外消耗');
    expect(h.send).not.toHaveBeenCalled();
    await h.service.close();
    const b = harness();
    await b.setup();
    await b.service.profile('sector/saveProfile', {
      account_id: account,
      revision: 1,
      profile: { ...templates.ai, budget: 0 },
    });
    await expect(b.service.search('sector/search', input)).rejects.toThrow('软预算');
    expect(await b.service.profile('sector/profile', { account_id: other })).toMatchObject({
      profile: templates.medical,
    });
    await b.service.close();
  });
  it('allows only an owned live result to be transferred and retains editorial fields only', async () => {
    const h = harness();
    await h.setup();
    await h.service.search('sector/search', input);
    const row = sectorResults([item], q, templates.medical, 1000).items[0];
    const save = vi.fn(async () => ({ id: 'test-card' }));
    const draft = {
      account_id: account,
      id: row.id,
      citationAuthorized: true,
      read: false,
      worth: true,
      medical: false,
      title: '自拟研究题目',
    };
    await expect(h.service.review('sector/addTopic', { ...draft, account_id: other }, save)).rejects.toThrow(
      '过期',
    );
    await expect(
      h.service.review('sector/addTopic', { ...draft, citationAuthorized: false }, save),
    ).rejects.toThrow();
    await h.service.review('sector/addTopic', draft, save);
    expect(save).toHaveBeenCalledWith(
      account,
      expect.any(String),
      draft.title,
      expect.stringContaining(row.url),
      true,
    );
    expect(JSON.stringify(save.mock.calls)).not.toContain(item.Summary);
    await h.service.close();
  });
  it('keeps an ambiguous failure reserved and never automatically retries the business request', async () => {
    const h = harness();
    await h.setup();
    h.send.mockRejectedValueOnce(Error('network unavailable'));
    await expect(h.service.search('sector/search', input)).rejects.toThrow('network');
    await expect(h.service.search('sector/search', input)).rejects.toThrow('待对账');
    expect(h.send).toHaveBeenCalledTimes(1);
    await h.service.close();
  });
  it('preserves zero and unknown answer totals separately and bounds answer text', async () => {
    const base = 'https://www.zhihu.com/question/12';
    const summary = '合成回答摘要';
    const row = { Summary: summary, Url: base + '/answer/45' };
    expect(questionSamples([row, { ...row, Summary: '联系电话 13800000000' }], base)).toEqual([
      { summary, url: row.Url },
    ]);
    const get = async (data: unknown) =>
      new ZhihuProvider(async () => Response.json({ Code: 0, Data: data })).answers(
        new URLSearchParams(),
        'fixture-value',
      );
    expect((await get({ Items: [], Paging: { Totals: 0 } })).total).toBe(0);
    expect((await get({ Items: [] })).total).toBeNull();
  });
  it('handles nonzero business errors under HTTP 200 without revealing upstream data', async () => {
    const send = vi.fn(async () => Response.json({ Code: 20001, Message: 'sensitive fixture' }));
    await expect(new ZhihuProvider(send).quota('fixture-value')).rejects.toThrow('鉴权');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
