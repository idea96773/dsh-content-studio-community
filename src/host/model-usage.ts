import { z } from 'zod';
import { AccountId } from '../shared/accounts';
import { usageMonth, usageRow, type ModelObserver, type UsageRow } from '../shared/model-usage';
import type { StorageDomainHandle, StorageDomainService } from './platform';

const monthly = z.strictObject({ account: AccountId, month: z.string(), rows: z.array(usageRow) });
export const usageSpec = { name: 'dsh_model_usage', version: 1, tables: { months: { valueSchema: monthly } } } as const;

function label(value: string) {
  return /^[\p{L}\p{N}._:/ -]{1,120}$/u.test(value) && !/https?:\/\/|sk-[a-z\d]{12}/i.test(value) ? value : '自定义模型';
}

export class ModelUsage {
  private handle?: Promise<StorageDomainHandle>;
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly domains: StorageDomainService, private readonly now = () => new Date()) {}

  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(usageSpec);
      void this.handle.catch(() => { this.handle = undefined; });
    }
    return (await this.handle).table('months');
  }

  observer(account: string, onFailure: () => void): ModelObserver {
    return (kind, providerName, modelName) => {
      const started = this.now().getTime();
      const provider = label(providerName), model = label(modelName);
      return result => {
        const at = this.now();
        const month = usageMonth(at);
        const key = account + '/' + month;
        this.pending = this.pending.then(async () => {
          const table = await this.table();
          const summary = monthly.parse(table.get(key) ?? { account, month, rows: [] });
          if (summary.account !== account || summary.month !== month) throw Error('调用记录归属异常');
          let row = summary.rows.find(r => r.kind === kind && r.provider === provider && r.model === model);
          if (!row) { row = { kind, provider, model, successful: 0, failed: 0, elapsedMs: 0, lastAt: at.toISOString() }; summary.rows.push(row); }
          if (result === 'verified') row.successful++; else row.failed++;
          row.elapsedMs += Math.max(0, at.getTime() - started);
          row.lastAt = at.toISOString();
          await table.put(key, summary);
        }).catch(onFailure);
      };
    };
  }

  async list(account: string, month: string): Promise<UsageRow[]> {
    await this.pending;
    const data = (await this.table()).get(account + '/' + month);
    if (!data) return [];
    const record = monthly.parse(data);
    if (record.account !== account || record.month !== month) throw Error('调用记录归属异常');
    return record.rows.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }
  async close() { await this.pending; if (this.handle) await (await this.handle).close(); }
}
