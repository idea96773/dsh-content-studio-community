import { WewriteServiceError } from './service-errors';
import { z } from 'zod';
import { profileCommands, profileRecord, type ProfileView } from '../shared/sector-profile';
import { platforms, sectorAuthCommands, type Pool, type Quotas } from '../shared/sector-discovery';
import type { CredentialsService, StorageDomainHandle, StorageDomainService } from './platform';
import { SectorCredential } from './sector-credential';
import { sectorReviewCommands, type LinkReview } from '../shared/sector-research';
import { medicalTrack } from './medical-evidence';
import { publicFetch } from './outbound-http';
import { OutboundPolicyError, publicPeer } from './outbound-address';
import { sectorSearchCommands, type SectorItem } from '../shared/sector-results';
import { sectorResults, questionSamples } from './sector-results';
import { ZhihuProvider, searchParams } from './zhihu-provider';

const pending = z.object({
  pool: z.enum(['global_search', 'zhihu_search', 'question_discovery']),
  used: z.number().int(),
  total: z.number().int(),
});
const ledger = z.strictObject({
  day: z.string(),
  attempts: z.record(z.string(), z.number().int().nonnegative()),
  pending: pending.nullable(),
  confirmed: z.record(z.string(), z.object({ total: z.number(), used: z.number() })).default({}),
  contended: z.boolean().default(false),
});
export const sectorSpec = {
  name: 'dsh_studio_sector_discovery',
  version: 1,
  tables: { budget: { valueSchema: ledger }, profiles: { valueSchema: profileRecord } },
} as const;
type State = z.infer<typeof ledger>;
function quotaDay(now: number) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}
export class SectorDiscovery {
  private readonly recent = new Map<
    string,
    { items: SectorItem[]; expires: number; timer: ReturnType<typeof setTimeout> }
  >();
  private opened?: Promise<StorageDomainHandle>;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    private domains: StorageDomainService,
    credentials: CredentialsService,
    private active: (account: string) => void,
    private provider = new ZhihuProvider(),
    private now = Date.now,
    private readonly protectedKey = new SectorCredential(credentials),
  ) {}
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private async domain() {
    this.opened ??= this.domains.open(sectorSpec).catch((e) => {
      this.opened = undefined;
      throw e;
    });
    return this.opened;
  }
  async close() {
    await this.tail;
    for (const entry of this.recent.values()) clearTimeout(entry.timer);
    this.recent.clear();
    await (await this.opened)?.close();
  }
  private async readProfile(account: string): Promise<ProfileView> {
    const data = (await this.domain()).table('profiles').get(account);
    return data === undefined ? { revision: 0, profile: null } : profileRecord.parse(data);
  }
  profile(method: keyof typeof profileCommands, raw: unknown) {
    return this.exclusive(async () => {
      const input = profileCommands[method].parse(raw);
      this.active(input.account_id);
      const current = await this.readProfile(input.account_id);
      if (method === 'sector/profile') {
        this.active(input.account_id);
        return current;
      }
      const update = profileCommands['sector/saveProfile'].parse(raw);
      if (update.revision !== current.revision) throw Error('配置已更新，请重新打开后再保存');
      const record = { profile: update.profile, revision: current.revision + 1 };
      const table = (await this.domain()).table('profiles');
      this.active(input.account_id);
      await table.put(input.account_id, record);
      return record;
    });
  }
  private async secret() {
    let value: string | undefined;
    try {
      value = await this.protectedKey.resolve();
    } catch {
      throw Error('宿主无法读取知乎凭据');
    }
    if (!value) throw Error('请在模型与设置中配置知乎 Access Secret');
    return value;
  }
  private async budget() {
    const table = (await this.domain()).table('budget');
    const stored = table.get('shared');
    const day = quotaDay(this.now());
    const previous = stored === undefined ? null : ledger.parse(stored);
    const state: State =
      previous?.day === day
        ? previous
        : { day, attempts: {}, pending: null, confirmed: {}, contended: false };
    return { state, save: () => table.put('shared', state) };
  }
  private reconcile(state: State, snapshot: Quotas) {
    const old = state.pending;
    for (const [pool, current] of Object.entries(snapshot)) {
      if (!current) continue;
      const prior = state.confirmed[pool];
      if (old?.pool === pool) {
        if (current.total !== old.total || current.used < old.used || current.used > old.used + 1)
          state.contended = true;
        if (current.total === old.total && current.used === old.used + 1) state.pending = null;
      } else if (prior && (current.total !== prior.total || current.used !== prior.used))
        state.contended = true;
      state.confirmed[pool] = { used: current.used, total: current.total };
    }
  }
  auth(method: keyof typeof sectorAuthCommands, raw: unknown) {
    return this.exclusive(async () => {
      const input = sectorAuthCommands[method].parse(raw);
      this.active(input.account_id);
      if (method === 'sector/key') {
        const { secret } = sectorAuthCommands['sector/key'].parse(raw);
        const { state } = await this.budget();
        if (state.pending) throw Error('上次调用尚待额度对账，暂不能更换密钥');
        this.active(input.account_id);
        try {
          await this.protectedKey.save(secret);
        } catch (error) {
          if (error instanceof WewriteServiceError) throw error;
          throw Error('知乎密钥保存失败，请检查本机凭据库是否可用或正在被占用');
        }
      }
      if (method === 'sector/quota') {
        const snapshot = await this.provider.quota(await this.secret());
        const { state, save } = await this.budget();
        this.reconcile(state, snapshot);
        await save();
        this.active(input.account_id);
        return {
          quotas: snapshot,
          contended: state.contended,
          pending: state.pending?.pool ?? null,
          spent: state.attempts[input.account_id] ?? 0,
        };
      }
      return { configured: await this.protectedKey.configured() };
    });
  }
  private selected(account: string, id: string) {
    this.active(account);
    const batch = this.recent.get(account);
    const row = batch && batch.expires > this.now() ? batch.items.find((r) => r.id === id) : undefined;
    if (!row) throw Error('本次结果已过期，请重新检索');
    return row;
  }
  async search(method: keyof typeof sectorSearchCommands, raw: unknown) {
    const input = sectorSearchCommands[method].parse(raw);
    const account = input.account_id;
    this.active(account);
    const { profile, revision } = await this.readProfile(account);
    if (!profile) throw Error('请先保存账号赛道配置');
    const limit = async () => {
      const current = await this.readProfile(account);
      if (current.revision !== revision) throw Error('配置已变化，请重新检索');
      return profile.budget;
    };
    if ('id' in input) {
      const question = this.selected(account, input.id).question;
      if (!question) throw Error('此线索未关联知乎问题');
      const response = await this.funded(account, 'question_discovery', input.exclusive, limit, (key) =>
        this.provider.answers(new URLSearchParams({ QuestionUrl: question, Offset: '0', Limit: '3' }), key),
      );
      this.selected(account, input.id);
      return {
        returned: response.items.items.length,
        total: response.items.total,
        pending: response.pending,
        question,
        samples: questionSamples(response.items.items, question),
      };
    }
    const q = input.query;
    if (!platforms.some((h) => h === q.host)) {
      const timeout = AbortSignal.timeout(6500);
      await new Promise<void>((resolve, reject) => {
        const stop = () => reject(Error('自定义域名公网解析超时'));
        timeout.addEventListener('abort', stop, { once: true });
        publicPeer(new URL('https://' + q.host))
          .then(
            () => resolve(),
            () => reject(Error('自定义域名未通过 AUD-09 公网解析')),
          )
          .finally(() => timeout.removeEventListener('abort', stop));
      });
    }
    const result = await this.funded(account, q.source, input.exclusive, limit, (key) =>
      this.provider.items(q.source, searchParams(q, Math.floor(this.now() / 1000)), key),
    );
    const batch = sectorResults(result.items, q, profile, this.now());
    const expires = this.now() + 10 * 60000;
    const prior = this.recent.get(account);
    if (prior) clearTimeout(prior.timer);
    const timer = setTimeout(() => this.recent.delete(account), 10 * 60000);
    timer.unref();
    this.recent.set(account, { items: batch.items, expires, timer });
    return { ...batch, pending: result.pending, expires };
  }
  async review(
    method: keyof typeof sectorReviewCommands,
    raw: unknown,
    add: (account: string, id: string, title: string, angle: string, medical: boolean) => Promise<unknown>,
  ) {
    const input = sectorReviewCommands[method].parse(raw);
    const row = this.selected(input.account_id, input.id);
    if (method === 'sector/checkLink') {
      let outcome: LinkReview;
      try {
        const response = await publicFetch(row.url, {
          method: 'HEAD',
          signal: AbortSignal.timeout(6500),
          redirect: 'manual',
        });
        await response.body?.cancel();
        const http = response.status;
        if (http === 401 || http === 403 || http === 405)
          outcome = {
            status: http === 401 ? '站点要求授权' : http === 403 ? '站点拒绝匿名预检' : '站点不支持 HEAD',
            url: row.url,
          };
        else if (http >= 200 && http < 300)
          outcome = { status: '已通过地址预检，正文待人工核读', url: row.url };
        else
          outcome = {
            status: http === 404 || http === 410 ? '链接已失效' : '重定向或站点异常，HTTP ' + http,
            url: null,
          };
      } catch (e) {
        outcome = {
          status: e instanceof OutboundPolicyError ? 'AUD-09 拦截，请核对系统 DNS' : '网络错误或超时',
          url: null,
        };
      }
      this.selected(input.account_id, input.id);
      return outcome;
    }
    const v = sectorReviewCommands['sector/addTopic'].parse(raw);
    if (v.title === row.title || (row.summary && row.summary.includes(v.title)))
      throw Error('请填写自己拟定的研究题目');
    const h = row.id;
    const id = [
      h.slice(0, 8),
      h.slice(8, 12),
      '5' + h.slice(13, 16),
      '8' + h.slice(17, 20),
      h.slice(20, 32),
    ].join('-');
    const angle = [
      '研究出处 ' + row.url,
      '正文' + (v.read ? '已人工核读' : '待核读'),
      '编辑判断 值得继续研究',
    ].join('\n');
    const { profile } = await this.readProfile(v.account_id);
    return add(
      v.account_id,
      id,
      v.title,
      angle,
      v.medical || row.risk.length > 0 || medicalTrack.test(profile?.name ?? ''),
    );
  }
  private funded<T>(
    account: string,
    pool: Pool,
    exclusiveUse: boolean,
    limit: () => Promise<number>,
    call: (key: string) => Promise<T>,
  ) {
    return this.exclusive(async () => {
      this.active(account);
      if (!exclusiveUse) throw Error('请先确认同一开发账户仅由本宿主使用免费额度');
      const secret = await this.secret();
      const { state, save } = await this.budget();
      const before = await this.provider.quota(secret);
      this.reconcile(state, before);
      await save();
      const quota = before[pool],
        spent = state.attempts[account] ?? 0;
      if (state.contended) throw Error('检测到共享额度出现额外消耗或额度池变化，今日停止调用');
      if (state.pending) throw Error('共享账户额度尚待对账，已暂停业务请求');
      if (!quota || quota.remaining < 2) throw Error('免费额度不足或无法确认，至少保留 1 次余量');
      if (spent >= (await limit())) throw Error('本账号今日软预算已用完');
      const stamp = this.now();
      if (quotaDay(stamp) !== state.day || (stamp + 8 * 3600000) % 86400000 > 86400000 - 30000)
        throw Error('额度结算跨日，请稍后重新查询');
      this.active(account);
      state.attempts[account] = spent + 1;
      state.pending = { pool, total: quota.total, used: quota.used };
      await save(); // Persist the reservation before sending, including across host restarts.
      // Scope can change while storage commits the reservation. No request has been sent yet.
      try {
        this.active(account);
      } catch (error) {
        state.pending = null;
        state.attempts[account] = spent;
        await save();
        throw error;
      }
      let result: T;
      try {
        result = await call(secret);
      } finally {
        try {
          const after = await this.provider.quota(secret);
          if (quotaDay(this.now()) === state.day) this.reconcile(state, after);
        } catch {
          /* An ambiguous charge stays reserved until an explicit quota lookup. */
        }
        await save();
      }
      this.active(account);
      return { items: result, pending: state.pending !== null || state.contended };
    });
  }
}
