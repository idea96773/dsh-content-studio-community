import type { CredentialsService } from './platform';
import { unwrapCredential } from './platform';
import { sectorCredentialRef, zhihuTarget } from './credential-registry';
export { sectorCredentialRef } from './credential-registry';

export class SectorCredential {
  constructor(private readonly store: CredentialsService) {}
  async save(value: string) { await this.store.set(sectorCredentialRef, value, zhihuTarget); }
  async resolve() { return unwrapCredential(await this.store.resolve(sectorCredentialRef, zhihuTarget)); }
  async configured() { return (await this.store.describe(sectorCredentialRef)).configured; }
}
