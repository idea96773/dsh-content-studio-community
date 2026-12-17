// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ImageModelCard } from '@/client/studio/StudioSettingsModels';
import type { WewriteRpc } from '@/client/lib/rpc';
import type { SharedSettingsView } from '@/shared/shared-settings';

afterEach(cleanup);

const probe = {
  providerId: 'openai', mode: 'access', model: 'gpt-image-2.6-sunburst', baseUrl: 'https://api.openai.com/v1',
  summary: '合成目录查询结果', ok: true, checks: [], testedAt: '2026-01-01T00:00:00Z', latencyMs: 5,
};

function showCard(cached = false) {
  const call = vi.fn();
  const view = {
    settings: { imageProviders: [{ providerId: 'openai', credentialRef: 'WEWRITE_IMG_OPENAI', model: probe.model }], defaultImageSize: '1024x1024' },
    imageCredentials: { WEWRITE_IMG_OPENAI: { configured: true } },
    modelActivity: { images: {} }, lastImageQueryTests: cached ? { openai: probe } : {},
  } as unknown as SharedSettingsView;
  const onRefresh = vi.fn(async () => {});
  render(<ImageModelCard rpc={{ call } as unknown as WewriteRpc} view={view} accountId={null}
    onUpdated={vi.fn()} onRefresh={onRefresh} />);
  return { call, onRefresh };
}

const query = () => screen.getByRole('button', { name: /查询模型权限/ }) as HTMLButtonElement;
const local = () => screen.getByRole('button', { name: '本地配置检查' }) as HTMLButtonElement;

it('offers only the local image check for providers without a catalog adapter', () => {
  const { call } = showCard();
  expect(query().disabled).toBe(false);
  for (const name of ['doubao', 'jimeng', 'gemini']) {
    fireEvent.click(screen.getByRole('tab', { name }));
    expect(screen.queryByRole('button', { name: /查询模型权限/ })).toBeNull();
    expect(screen.getByText(/未接入只读模型查询/)).toBeTruthy();
    expect(local().disabled).toBe(false);
  }
  fireEvent.click(screen.getByRole('tab', { name: '优创 AI' }));
  expect(query().disabled).toBe(false);
  expect(call).not.toHaveBeenCalled();
});

it.each([
  ['图像模型 ID', 'gpt-image-2.6-flare'],
  ['图像供应商 API 地址', 'https://example.org/v1'],
  ['图像供应商 API Key', 'unsaved-synthetic'],
])('does not show the previous successful probe after changing %s', (label, value) => {
  const { call } = showCard(true);
  expect(screen.getByText(probe.summary)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(screen.queryByText(probe.summary)).toBeNull();
  expect(screen.queryByText('模型查询通过')).toBeNull();
  if (label.endsWith('Key')) {
    expect(local().disabled).toBe(true);
    expect(query().disabled).toBe(true);
    expect(screen.getByText(/请先保存新密钥/)).toBeTruthy();
  }
  expect(call).not.toHaveBeenCalled();
});

it('retains a matching catalog result only for the same canonical address and model', () => {
  showCard(true);
  const address = screen.getByLabelText('图像供应商 API 地址');
  fireEvent.change(address, { target: { value: 'https://API.OPENAI.COM:443/v1/' } });
  expect(screen.getByText(probe.summary)).toBeTruthy();
  fireEvent.change(address, { target: { value: 'https://api.openai.com/v2/' } });
  expect(screen.queryByText(probe.summary)).toBeNull();
});

it('does not paint a late OpenAI response onto another provider', async () => {
  const { call, onRefresh } = showCard();
  let finish!: (result: typeof probe) => void;
  call.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(query());
  expect(call).toHaveBeenCalledWith('settings/shared/testImage', expect.objectContaining({ providerId: 'openai', mode: 'access' }));
  fireEvent.click(screen.getByRole('tab', { name: 'gemini' }));
  await act(async () => finish(probe));
  expect(screen.queryByText(probe.summary)).toBeNull();
  expect(onRefresh).not.toHaveBeenCalled();
});
