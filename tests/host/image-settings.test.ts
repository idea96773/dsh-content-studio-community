import { describe, expect, it, vi } from 'vitest';
import { SharedSettingsService } from '@/host/shared-settings';
import { WeWriteService } from '@/host/service';
import { makeCredentials, MemoryDomain } from './service-harness';

describe('Image configuration checks', () => {
  async function imageCheckService(fetchImpl: typeof fetch, providerId = 'openai') {
    const { service: credentials } = makeCredentials({
      ['WEWRITE_IMG_' + providerId.toUpperCase()]: 'synthetic-catalog-only',
    });
    const llm = { stream() { throw new Error('Image configuration must not invoke a language model'); } };
    const workspace = await WeWriteService.open({ domain: new MemoryDomain(), credentials, llm, fetchImpl });
    const svc = new SharedSettingsService({
      workspace, credentials, llm, fetchImpl,
      currentAccount: () => null, assertWritableScope: () => undefined,
    });
    return { svc, credentials };
  }

  it.each(['doubao', 'jimeng', 'gemini'])('never presents an unsupported %s catalog probe as a permission check', async providerId => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { svc, credentials } = await imageCheckService(fetchImpl, providerId);
    const input = { providerId, mode: 'access' };
    const resolve = vi.spyOn(credentials, 'resolve');
    vi.stubEnv('DSH_STUDIO_PYTHON', process.execPath);
    try {
      const broken = await svc.dispatch('settings/shared/testImage', input);
      expect(broken).toMatchObject({
        ok: false, mode: 'local', billingRisk: 'none',
        checks: expect.arrayContaining([expect.objectContaining({ label: '本机图片解码', ok: false })]),
      });
    } finally { vi.unstubAllEnvs(); }
    const local = await svc.dispatch('settings/shared/testImage', input);
    expect(local).toMatchObject({
      ok: true, mode: 'local', summary: expect.stringContaining('未验证模型权限'),
      checks: expect.arrayContaining([expect.objectContaining({ label: '本机图片解码', ok: true })]),
    });
    expect(JSON.stringify(local)).not.toContain('只读模型权限探测');
    expect(resolve).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    const view = await svc.dispatch('settings/shared/read', {}) as { lastImageQueryTests: object };
    expect(view.lastImageQueryTests).toEqual({});
  });

  it.each(['remove', 'replace key'])('discards a delayed catalog response after a configuration change (%s)', async change => {
    let finish!: (result: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(resolve => { finish = resolve; }));
    const { svc } = await imageCheckService(fetchImpl);
    const pending = svc.dispatch('settings/shared/testImage', { providerId: 'openai', mode: 'access' });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    if (change === 'remove') await svc.dispatch('settings/shared/save', { imageProviders: [] });
    else await svc.dispatch('settings/shared/setImageKey', {
      providerId: 'openai', apiKey: 'new-synthetic-key', expectedBase: 'https://api.openai.com/v1',
    });
    finish(Response.json({ data: [{ id: 'gpt-image-2.6-sunburst' }] }));
    await expect(pending).rejects.toThrow(/配置已变化/);
    const view = await svc.dispatch('settings/shared/read', {}) as { lastImageQueryTests: object };
    expect(view.lastImageQueryTests).toEqual({});
  });

  it('does not send a catalog request if the provider was removed while reading the key', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { svc, credentials } = await imageCheckService(fetchImpl);
    let release!: (key: string) => void;
    const resolve = vi.spyOn(credentials, 'resolve').mockImplementationOnce(() => new Promise<string>(done => { release = done; }));
    const pending = svc.dispatch('settings/shared/testImage', { providerId: 'openai', mode: 'access' });
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    await svc.dispatch('settings/shared/save', { imageProviders: [] });
    release('synthetic-catalog-only');
    await expect(pending).rejects.toThrow(/配置已变化/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps the most recent catalog response and distinguishes an unlisted model from verified access', async () => {
    let finish!: (result: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    const { svc } = await imageCheckService(fetchImpl);
    const input = { providerId: 'openai', mode: 'access' };
    const pending = svc.dispatch('settings/shared/testImage', input);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    const current = await svc.dispatch('settings/shared/testImage', { ...input, model: 'another-model' });
    expect(current).toMatchObject({ ok: true, mode: 'access', summary: expect.stringContaining('未列出 another-model') });
    finish(Response.json({ data: [{ id: 'gpt-image-2.6-sunburst' }] }));
    await expect(pending).rejects.toThrow(/已有更新的检查/);
    expect(await svc.dispatch('settings/shared/read', {})).toMatchObject({ lastImageQueryTests: { openai: current } });
    const removed = await svc.dispatch('settings/shared/save', { imageProviders: [] }) as { lastImageQueryTests: object };
    expect(removed.lastImageQueryTests).toEqual({});
  });

  it.each([
    ['openai', 'https://api.openai.com/v1/models', 'gpt-image-2.6-sunburst'],
    ['youchuang', 'https://xp.token6688.com/v1/models', 'gt-image-2.6-sunburst'],
  ])('uses just one read-only catalog request for %s', async (providerId, url, model) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ id: model }] }));
    const { svc } = await imageCheckService(fetchImpl, providerId);
    const check = await svc.dispatch('settings/shared/testImage', { providerId, mode: 'access', model });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'GET', redirect: 'error' }));
    expect(check).toMatchObject({ ok: true, mode: 'access', billingRisk: 'none', availableModels: [model] });
    expect(JSON.stringify(check)).not.toContain('synthetic-catalog-only');
    const view = await svc.dispatch('settings/shared/read', {}) as { modelActivity: { images: object } };
    expect(view.modelActivity.images).toEqual({});
  });
});
