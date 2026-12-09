import { homedir } from 'node:os';
import { WewriteServiceError } from './service-errors';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { accountWechatRefPattern, checkTarget, ownedCredentials, sectorCredentialRef, type CredentialTarget } from './credential-registry';
import { unwrapCredential, type CredentialsService } from './platform';
import { dpapi } from './windows-credential-codec';
import { registerFingerprints, rememberCredential } from './credential-write-guard';

const legacyPrefix = 'dsh-sector-dpapi-v1:';
const prefix = 'dsh-owned-dpapi-v1:';
function missing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT'; }

/** Plugin-owned Windows vault. The host's unverified writable backend never receives new values. */
export class OwnedCredentials implements CredentialsService {
  constructor(private readonly host: CredentialsService, private readonly home = process.env.DSH_HOME?.trim() || path.join(homedir(), '.dsh'),
    private readonly codec = dpapi, private readonly platform: NodeJS.Platform = process.platform) {}
  private async location(ref: string) {
    if (!ownedCredentials.has(ref) && !accountWechatRefPattern.test(ref)) throw Error('未知凭据引用');
    if (this.platform !== 'win32' || !this.home || !path.isAbsolute(this.home)) return;
    const root = await realpath(this.home).catch(error => { if (!missing(error)) throw error; });
    if (!root) return;
    const scope = process.platform === 'win32' ? root.toLowerCase() : root;
    const dir = path.join(root, 'content-studio-credentials-v1');
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) throw Error('凭据目录被重定向');
    } catch (error) { if (!missing(error)) throw error; }
    return { scope, dir, file: path.join(dir, ref + '.dpapi') };
  }
  private async exists(file?: string) {
    if (!file) return false;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1 || info.isSymbolicLink()) throw Error('凭据文件被重定向');
      return true;
    }
    catch (error) { if (missing(error)) return false; throw error; }
  }
  async describe(ref: string) {
    if (!ownedCredentials.has(ref) && !accountWechatRefPattern.test(ref)) return {configured:false, writable:false};
    const loc = await this.location(ref);
    if (accountWechatRefPattern.test(ref)) return {configured:await this.exists(loc?.file),writable:!!loc,source:'plugin-dpapi'};
    const old = await this.host.describe(ref);
    if (old.configured) {
      if (old.source === 'env') return { configured:true, writable:false, source:'env' };
      if (old.source === 'file' && ref === sectorCredentialRef) {
        try { return { configured:Boolean(await this.resolve(ref, ownedCredentials.get(ref))), writable:false, source:'legacy' }; }
        catch { /* Locked and unsealed records require the holder. */ }
      }
      return {configured:false, writable:false, source:'legacy'};
    }
    return {configured: await this.exists(loc?.file), writable: Boolean(loc) && old.writable === true, source: loc ? 'plugin-dpapi' : 'unavailable'};
  }
  /** Load only encrypted leak-detector metadata before opening any business storage. */
  async initializeWriteGuard() {
    const vault = await this.location(sectorCredentialRef);
    const files = vault ? await readdir(vault.dir).catch(error => { if (missing(error)) return []; throw error; }) : [];
    const scoped = files.filter(file => file.endsWith('.dpapi')).map(file => file.slice(0,-6)).filter(ref => accountWechatRefPattern.test(ref));
    for (const ref of [...ownedCredentials.keys(), ...scoped]) {
      const loc = await this.location(ref);
      if (!loc || !await this.exists(loc.file)) continue;
      await this.verifyMetadata(await readFile(loc.file,'utf8'),loc.scope,ref);
    }
  }
  private async verifyMetadata(sealed:string, scope:string, ref:string) {
    try {
      const parts = sealed.split('\n');
      if (parts.length !== 2 || !parts[0].startsWith(prefix)) throw Error();
      const blob = parts[0].slice(prefix.length);
      const safe = JSON.parse(await this.codec('unprotect',parts[1]));
      if (safe.v !== 1 || safe.ref !== ref || safe.scope !== scope ||
          safe.checksum !== createHash('sha256').update(blob).digest('hex')) throw Error();
      registerFingerprints(safe.fingerprints);
      return blob;
    } catch { throw Error('凭据写入保护元数据无法验证，请由持有人检查该工作区'); }
  }
  private async decode(file: string, scope: string, ref: string) {
    const sealed = await readFile(file, 'utf8');
    try {
      const blob = await this.verifyMetadata(sealed,scope,ref);
      const record = JSON.parse(await this.codec('unprotect',blob));
      if (record.v !== 1 || record.ref !== ref || record.scope !== scope ||
          typeof record.value !== 'string' || !record.value) throw Error();
      checkTarget(ref, record.target);
      return record as {value:string; target:CredentialTarget};
    } catch { throw Error('凭据封装损坏、作用域不匹配或用户保护不可用'); }
  }
  async resolve(ref: string, target?: CredentialTarget) {
    const use = checkTarget(ref, target);
    const old = accountWechatRefPattern.test(ref) ? {configured:false,source:''} : await this.host.describe(ref);
    let result: string | undefined;
    if (old.configured) {
      if (use.origin !== ownedCredentials.get(ref)?.origin) throw Error('旧引用只允许登记的官方域名');
      if (old.source !== 'env' && !(ref === sectorCredentialRef && old.source === 'file'))
        throw Error('历史凭据需由持有人批准迁移');
      const raw = await this.host.resolve(ref);
      if (!raw || typeof raw !== 'object' || raw.source !== old.source) throw Error('凭据来源发生变化');
      const value = unwrapCredential(raw);
      if (old.source === 'env') result = value;
      else if (value?.startsWith(legacyPrefix)) result = await this.codec('unprotect', value.slice(legacyPrefix.length));
      else throw Error('历史凭据需由持有人批准迁移');
    } else {
      const loc = await this.location(ref);
      if (!loc || !await this.exists(loc.file)) return undefined;
      const record = await this.decode(loc.file, loc.scope, ref);
      if (record.target.origin !== use.origin) throw Error('接收域名已变化，请为已保存的地址重新录入凭据');
      result = record.value;
    }
    if (result && result.length < 8) throw Error('凭据长度不足以安全识别');
    if (result) rememberCredential(result);
    return result;
  }
  async set(ref: string, value: string, target?: CredentialTarget) {
    const use = checkTarget(ref, target);
    const loc = await this.location(ref);
    if (!loc) throw new WewriteServiceError('vault-unavailable', this.platform === 'win32' ? '找不到当前 Harness 的凭据目录，请从已初始化的 Profile 打开工作台' : '本平台尚不支持 Windows 本机凭据库，请使用宿主环境凭据');
    if (value.length < 8 || Buffer.byteLength(value) > 4096) throw new WewriteServiceError('credential-length', '密钥长度不符合要求，请重新复制完整密钥');
    const fingerprints = rememberCredential(value);
    await mkdir(loc.dir, { recursive: true });
    const lock = loc.file + '.lock';
    const handle = await open(lock, 'wx').catch(() => { throw Error('凭据写入被锁定，请核对并发操作或中断记录'); });
    const temp = loc.file + '.' + randomUUID() + '.tmp';
    try {
      const previous = accountWechatRefPattern.test(ref) ? {configured:false,writable:true} : await this.host.describe(ref);
      if (previous.configured || previous.writable !== true) throw new WewriteServiceError('vault-readonly', '宿主来源只读或历史引用仍在使用');
      if (await this.exists(loc.file)) await this.decode(loc.file, loc.scope, ref);
      const record = {v:1, scope:loc.scope, ref, target:use, value};
      const blob = await this.codec('protect', JSON.stringify(record));
      const metadata = JSON.stringify({v:1,scope:loc.scope,ref,fingerprints,checksum:createHash('sha256').update(blob).digest('hex')});
      const protectedMetadata = await this.codec('protect',metadata);
      if (await this.codec('unprotect',protectedMetadata) !== metadata) throw Error('凭据保护记录写入校验失败');
      const out = await open(temp, 'wx', 0o600);
      try { await out.writeFile(prefix + blob + '\n' + protectedMetadata); await out.sync(); } finally { await out.close(); }
      const verified = await this.decode(temp, loc.scope, ref);
      if (verified.value !== value || verified.target.origin !== use.origin) throw Error('凭据写入校验失败');
      await rename(temp, loc.file);
    } finally {
      try { await unlink(temp).catch(error => { if (!missing(error)) throw error; }); }
      finally { await handle.close(); await unlink(lock); }
    }
  }
  async unset(): Promise<void> { throw Error('凭据移除需由持有人单独授权'); }
}
