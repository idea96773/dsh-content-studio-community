import { describe, expect, it, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, copyFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { OwnedCredentials } from '@/host/owned-credentials';
import { ownedCredentials, wechatTarget, imageTarget, zhihuTarget } from '@/host/credential-registry';
import { protectDomains } from '@/host/credential-write-guard';
import { diagnosticError, redactKeys } from '@/shared/redaction';
import { makeCredentials, MemoryDomain } from './service-harness';
import { WeWriteService } from '@/host/service';
import { generateVisualArt } from '@/host/visual-art';
import { visualArtRequest } from '@/shared/visual-art';
import { makeLlm, silentLogger } from './service-harness';
import { domainSpec } from '@/host/domain';

const folders:string[] = [];
const ref = 'WEWRITE_IMG_OPENAI';
const target = imageTarget('openai');
const marker = () => randomBytes(24).toString('base64url');
async function home() {
  const dir = await mkdtemp(path.join(tmpdir(),'studio-sec-fixture-'));
  folders.push(dir); return dir;
}
afterEach(async () => { for (const dir of folders.splice(0)) await rm(dir,{recursive:true,force:true}); });
// A deterministic contract test needs a disposable protection identity, independent of OS.
function syntheticCodec() {
  const values = new Map<string,string>();
  return async (mode:'protect'|'unprotect', input:string) => {
    if (mode === 'protect') { const id = marker(); values.set(id,input); return id; }
    const data = values.get(input); if (!data) throw Error('fixture protection unavailable'); return data;
  };
}
async function fixture() {
  const root = await home(), legacy = makeCredentials(), codec = syntheticCodec();
  const reopen = () => new OwnedCredentials(legacy.service,root,codec,'win32');
  return {root, legacy, codec, reopen, vault:reopen(), file:path.join(root,'content-studio-credentials-v1',ref+'.dpapi')};
}
describe('owned credential governance', () => {
  it.runIf(process.platform==='win32')('saves and reopens both real DPAPI envelopes in the default Harness home with Unicode paths', async () => {
    const profile = path.join(await home(),'中文 用户');
    await mkdir(path.join(profile,'.dsh'),{recursive:true});
    vi.stubEnv('USERPROFILE',profile);
    vi.stubEnv('DSH_HOME',undefined);
    const host = makeCredentials().service;
    try {
      for (const [id,use] of [[ref,target],['WEWRITE_ZHIHU_ACCESS_SECRET',zhihuTarget]] as const) {
        const value = marker();
        await new OwnedCredentials(host).set(id,value,use);
        const sealed = await readFile(path.join(profile,'.dsh','content-studio-credentials-v1',id+'.dpapi'),'utf8');
        expect(sealed).not.toContain(value);
        expect(await new OwnedCredentials(host).resolve(id,use)).toBe(value);
      }
    } finally { vi.unstubAllEnvs(); }
  },60000);
  it('binds all registered references to purpose and origin across reopen', async () => {
    const f = await fixture();
    expect(ownedCredentials.size).toBe(12);
    for (const [id,use] of ownedCredentials) {
      const key = marker(); await f.vault.set(id,key,use);
      expect(await f.reopen().resolve(id,use)).toBe(key);
      await expect(f.vault.resolve(id,use.purpose === 'wechat' ? zhihuTarget : wechatTarget())).rejects.toThrow();
      await expect(f.vault.resolve(id,{...use,origin:'https://other.example:8443'})).rejects.toThrow();
    }
    expect(f.legacy.calls.resolve).toEqual([]); expect(f.legacy.calls.set).toEqual([]);
    await expect(f.vault.resolve('HARNESS_NATIVE_KEY',target)).rejects.toThrow();
    await expect(f.vault.set(ref,marker())).rejects.toThrow();
  });
  it('requires re-entry after changing origin and isolates prior clients', async () => {
    const f = await fixture(), first = marker(), second = marker(), custom = imageTarget('openai','https://images.example:8443/v1');
    await f.vault.set(ref,first,target); await expect(f.vault.resolve(ref,custom)).rejects.toThrow();
    await f.vault.set(ref,second,custom); expect(await f.reopen().resolve(ref,custom)).toBe(second);
    await expect(f.vault.resolve(ref,target)).rejects.toThrow();
    expect(await f.legacy.service.resolve(ref)).toBeUndefined();
    expect(await readFile(f.file,'utf8')).not.toContain(second);
  });
  it('rejects stale settings through the workspace, WeChat and visual studio before any network I/O', async () => {
    const f = await fixture(), fetchImpl = vi.fn<typeof fetch>();
    const workspace = await WeWriteService.open({domain:new MemoryDomain(),credentials:f.vault,logger:silentLogger,
      llm:{stream:makeLlm().stream},fetchImpl});
    try {
      await workspace.setCredential('WEWRITE_WECHAT_SECRET',marker());
      await workspace.setCredential(ref,marker());
      const alternate = 'https://different.example/v1';
      await workspace.setConfig({wechatApiBaseUrl:alternate, imageProviders:[{providerId:'openai',baseUrl:alternate,credentialRef:ref}]});
      await expect(workspace.setCredential(ref,marker(),target.origin)).rejects.toThrow('域名');
      await expect(workspace.diagnoseWeChat()).rejects.toThrow('域名');
      const input = visualArtRequest.parse({account_id:'acct_'+'1'.repeat(32),articleId:'fixture', sourceVersion:'a'.repeat(64),
        provider:'openai',scene:'research',placement:'illustration',confirmed:true});
      await expect(generateVisualArt(input,workspace.settings,{credentials:f.vault,fetchImpl},new AbortController().signal)).rejects.toThrow('域名');
      expect(fetchImpl).not.toHaveBeenCalled();
      const next = marker(); await workspace.setCredential(ref,next,alternate);
      expect(await f.vault.resolve(ref,imageTarget('openai',alternate))).toBe(next);
    } finally { await workspace.dispose(); }
  });
  it('rejects unverified platforms, legacy plaintext, external vaults and environment rebinding', async () => {
    const f = await fixture();
    for (const platform of ['linux','darwin'] as const) {
      const store = new OwnedCredentials(f.legacy.service,f.root,f.codec,platform);
      await expect(store.set(ref,marker(),target)).rejects.toThrow();
      expect((await store.describe(ref)).writable).toBe(false);
    }
    for (const source of ['file','unverified','env']) {
      const key = marker(), host = {...f.legacy.service,describe:()=>({configured:true,writable:true,source}),
        resolve:()=>({value:key,source})};
      const store = new OwnedCredentials(host,f.root,f.codec,'win32');
      await expect(store.set(ref,marker(),target)).rejects.toThrow();
      if (source === 'env') expect(await store.resolve(ref,target)).toBe(key);
      else await expect(store.resolve(ref,target)).rejects.toThrow();
      await expect(store.resolve(ref,imageTarget('openai','https://other.example'))).rejects.toThrow();
    }
  });
  it('keeps committed data across concurrent changes and fails closed on damage or foreign identity', async () => {
    const f = await fixture(), one = marker(), two = marker();
    const outcomes = await Promise.allSettled([f.vault.set(ref,one,target),f.reopen().set(ref,two,target)]);
    expect(outcomes.some(entry=>entry.status==='fulfilled')).toBe(true);
    const winner = await f.reopen().resolve(ref,target);
    expect([one,two]).toContain(winner);
    const before = await readFile(f.file,'utf8');
    const broken = new OwnedCredentials(f.legacy.service,f.root,syntheticCodec(),'win32');
    await expect(broken.set(ref,marker(),target)).rejects.toThrow();
    expect(await readFile(f.file,'utf8')).toBe(before);
    await writeFile(f.file+'.lock','');
    await expect(f.vault.set(ref,marker(),target)).rejects.toThrow('锁定');
    expect(await f.reopen().resolve(ref,target)).toBe(winner);
    const other = await home(), dest = path.join(other,'content-studio-credentials-v1');
    await mkdir(dest); await copyFile(f.file,path.join(dest,path.basename(f.file)));
    await expect(new OwnedCredentials(f.legacy.service,other,f.codec,'win32').resolve(ref,target)).rejects.toThrow();
    await rm(f.file+'.lock'); await writeFile(f.file,before.slice(0,30));
    await expect(f.vault.resolve(ref,target)).rejects.toThrow();
    await expect(f.vault.set(ref,marker(),target)).rejects.toThrow();
    expect(await readFile(f.file,'utf8')).toBe(before.slice(0,30));
  });
  it('blocks credential material before business writes, updates and diagnostics', async () => {
    const f = await fixture(), key = marker(); await f.vault.set(ref,key,target);
    const raw = new MemoryDomain();
    const domain = await protectDomains({open:async()=>raw}).open(domainSpec);
    await expect(domain.global.set({settings:{AppSecret:key}})).rejects.toThrow();
    for (const name of ['tasks','articles','materials']) {
      const table = domain.table(name); await table.put('clean',{note:'clean'});
      await expect(table.put('bad',{note:'prefix'+key+'suffix'})).rejects.toThrow();
      await expect(table.update('clean', () => ({detail:key}))).rejects.toThrow();
      expect(raw.table(name).get('clean')).toEqual({note:'clean'});
      expect(raw.table(name).get('bad')).toBeUndefined();
    }
    expect(JSON.stringify(redactKeys(new Error('diagnostics '+key)))).not.toContain(key);
    expect(diagnosticError({code:'test',message:key}).message).toBe('[redacted]');
  });
});
