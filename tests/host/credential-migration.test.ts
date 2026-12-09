import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { OwnedCredentials } from '@/host/owned-credentials';
import { imageTarget } from '@/host/credential-registry';
import { makeCredentials } from './service-harness';

it.runIf(process.platform === 'win32')('stages synthetic re-enrollment, verifies native readback, then retires exactly the approved fixture revision',async()=>{
  const root = await mkdtemp(path.join(tmpdir(),'sec01-migration-'));
  try {
    const id = 'WEWRITE_IMG_OPENAI', use = imageTarget('openai');
    const original = randomBytes(32).toString('hex'), newer = randomBytes(32).toString('hex');
    const legacy = makeCredentials({[id]:original});
    const active = new OwnedCredentials(legacy.service,root);
    await expect(active.resolve(id,use)).rejects.toThrow('迁移');
    // Separate stopped-host rehearsal. The staging context has no legacy reader or production handle.
    const empty = makeCredentials(), staged = new OwnedCredentials(empty.service,root);
    await staged.set(id,original,use);
    expect(await new OwnedCredentials(empty.service,root).resolve(id,use)).toBe(original);
    // Interruption after staging: production view stays blocked and original remains recoverable.
    await expect(active.resolve(id,use)).rejects.toThrow('迁移');
    expect(legacy.store.get(id)).toBe(original);
    // In this synthetic fixture compare + delete is synchronous. The real host has no CAS.
    function retireApprovedFixture(expected:string) {
      if (legacy.store.get(id)!==expected) throw Error('fixture revision changed');
      legacy.store.delete(id);
    }
    legacy.store.set(id,newer);
    expect(()=>retireApprovedFixture(original)).toThrow();
    expect(legacy.store.get(id)).toBe(newer);
    await staged.set(id,newer,use);
    expect(await staged.resolve(id,use)).toBe(newer);
    retireApprovedFixture(newer);
    const restart = new OwnedCredentials(legacy.service,root);
    await restart.initializeWriteGuard();
    expect(await restart.resolve(id,use)).toBe(newer);
    expect(await legacy.service.resolve(id)).toBeUndefined();
    const file = path.join(root,'content-studio-credentials-v1',id+'.dpapi');
    const disk = await readFile(file,'utf8');
    expect(disk).not.toContain(original); expect(disk).not.toContain(newer);
    // Only the non-reusable encrypted synthetic record is transferred between disposable CI runners.
    if (process.env.SEC01_ARTIFACT_DIR) {
      const out=process.env.SEC01_ARTIFACT_DIR;
      await mkdir(out,{recursive:true}); await copyFile(file,path.join(out,'synthetic.dpapi'));
    }
  } finally { await rm(root,{recursive:true,force:true}); }
},90000);
