import { storedStrategy, type Strategy, type StoredStrategy } from '../shared/strategy';
import type { StorageDomainService, StorageDomainHandle } from './platform';
export const strategySpec = {
  name: 'dsh_studio_strategies',
  version: 1,
  tables: { strategies: { valueSchema: storedStrategy } },
} as const;
export class StrategyStore {
  private handle?: Promise<StorageDomainHandle>;
  constructor(private readonly domains: StorageDomainService) {}
  private async table() {
    if (!this.handle) {
      this.handle = this.domains.open(strategySpec);
      void this.handle.catch(() => {
        this.handle = undefined;
      });
    }
    return (await this.handle).table('strategies');
  }
  async read(id: string): Promise<StoredStrategy | null> {
    const record = (await this.table()).get(id);
    if (record === undefined) return null;
    const value = storedStrategy.parse(record);
    if (value.account_id !== id) throw new Error('策略归属校验失败');
    return value;
  }
  // Called inside the same host write queue as account selection and archive.
  async save(id: string, revision: number, strategy: Strategy) {
    const previous = await this.read(id);
    if ((previous?.revision ?? 0) !== revision) throw new Error('策略版本已更新，请重新读取后合并修改');
    for (const key of ['axes', 'columns'] as const) {
      const ids = new Set(strategy[key].map((row) => row.id));
      if (previous?.strategy[key].some((row) => !ids.has(row.id)))
        throw new Error('历史主轴和栏目只能停用');
    }
    const next = storedStrategy.parse({
      account_id: id,
      revision: revision + 1,
      updatedAt: new Date().toISOString(),
      strategy,
    });
    await (await this.table()).put(id, next);
    return next;
  }
  async close() {
    if (this.handle) await (await this.handle).close();
  }
}
