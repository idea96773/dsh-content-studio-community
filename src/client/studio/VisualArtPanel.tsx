import { useEffect, useRef, useState } from 'react';
import type { SharedSettingsView } from '@/shared/shared-settings';
import type { ImageProviderConfig } from '@/shared/contract';
import {
  DEFAULT_PROVIDER_MODELS,
  isStudioImageProvider,
  type ImageProviderId,
} from '@/shared/image-provider-ids';
import { isStudioImageModel } from '@/shared/image-aspect';
import { artScenes, visualArtPrompt, type VisualArtRequest, type VisualArtResult } from '@/shared/visual-art';
import { Icon } from '../components/Icon';
import type { WewriteRpc } from '../lib/rpc';
import { useStore } from '../store';
import { StudioButton } from './ui';
import { decodeLocalImage, type VisualCard } from './VisualCards';

export async function localImage(file: File) {
  if (!/^image\/(png|jpe?g|webp)$/.test(file.type) || file.size > 8 * 1024 * 1024) {
    throw Error('请选择 8 MB 以内的 PNG、JPEG 或 WebP 图片。');
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error('本机图片读取失败。'));
    reader.readAsDataURL(file);
  });
  await decodeLocalImage(url);
  return url;
}

export function VisualArtPanel({
  mode = 'inline',
  scope,
  rpc,
  placement,
  excerpts,
  apply,
  notify,
  cards,
  selectedCardIndex = 0,
  onSelectCardIndex,
  currentImage,
  onOpenCardsTab,
}: {
  mode?: 'inline' | 'standalone';
  scope: Pick<VisualArtRequest, 'account_id' | 'articleId' | 'sourceVersion'>;
  rpc: WewriteRpc;
  placement: VisualArtRequest['placement'];
  excerpts: string[];
  apply(url: string): void;
  notify(message: string): void;
  cards?: readonly VisualCard[];
  selectedCardIndex?: number;
  onSelectCardIndex?: (index: number) => void;
  currentImage?: string;
  onOpenCardsTab?: () => void;
}) {
  const { navigate } = useStore();
  const [open, setOpen] = useState(mode === 'standalone');
  const [sharedConfig, setSharedConfig] = useState<{
    imageAspects: SharedSettingsView['settings']['imageAspects'];
    imageProviders: readonly ImageProviderConfig[];
    credentials: Readonly<Record<string, { readonly configured: boolean; readonly writable: boolean }>>;
  }>();
  const [provider, setProvider] = useState<ImageProviderId>();
  const [scene, setScene] = useState<keyof typeof artScenes>('journal');
  const [description, setDescription] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastResult, setLastResult] = useState<{ provider: string; model: string; url: string } | null>(null);
  const generation = useRef<AbortController | null>(null);

  const creative = { scene, placement, description, excerpt };

  useEffect(() => () => {
    generation.current?.abort();
  }, []);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    rpc
      .call<SharedSettingsView>('settings/shared/read', { account_id: scope.account_id }, request.signal)
      .then((value) => {
        if (!request.signal.aborted) {
          setSharedConfig({
            imageAspects: value.settings.imageAspects,
            imageProviders: value.settings.imageProviders,
            credentials: value.imageCredentials,
          });
          setError('');
        }
      })
      .catch((e) => {
        if (!request.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      });
    return () => request.abort();
  }, [rpc, open, scope.account_id]);

  const chain = sharedConfig?.imageProviders ?? [];
  const available = chain.filter((p, index) => sharedConfig?.credentials[p.credentialRef]?.configured
    || (index === 0 && p.providerId === 'youchuang'));
  const selected = available.find((p) => p.providerId === provider) || available[0];
  const savedAspect = selected && (selected.providerId === 'youchuang' || selected.providerId === 'openai')
    && isStudioImageModel(selected.providerId, selected.model || DEFAULT_PROVIDER_MODELS[selected.providerId])
    ? sharedConfig?.imageAspects?.[selected.providerId] : undefined;
  const hasKey = !!selected && !!sharedConfig?.credentials[selected.credentialRef]?.configured;

  async function generate() {
    if (!selected || !isStudioImageProvider(selected.providerId) || !hasKey || generation.current) return;
    const request = new AbortController();
    generation.current = request;
    setBusy(true);
    setError('');
    try {
      const response = await rpc.call<VisualArtResult>(
        'visual/generateArt',
        {
          ...scope,
          ...creative,
          confirmed: true,
          provider: selected.providerId,
          expectedModel: selected.model || DEFAULT_PROVIDER_MODELS[selected.providerId],
        } satisfies VisualArtRequest,
        request.signal,
      );
      const url = 'data:' + response.mime + ';base64,' + response.base64;
      await decodeLocalImage(url);
      if (!request.signal.aborted) {
        setLastResult({ provider: response.provider, model: response.model, url });
        apply(url);
        notify('当前卡片的图片来自 ' + response.provider + ' / ' + response.model + '。');
      }
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      generation.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const formBody = (
    <div className="vs-fields">
      <div className="vs-art-meta">
        <span className="vs-badge vs-badge--ok">已获视觉生成授权</span>
        {selected ? (
          <span className="vs-badge vs-badge--neutral">
            当前模型：{selected.providerId === 'youchuang' ? '优创 AI · ZQPL' : selected.providerId} / {selected.model || DEFAULT_PROVIDER_MODELS[selected.providerId]}
          </span>
        ) : (
          <span className="vs-badge vs-badge--warn">未配置图像供应商密钥</span>
        )}
      </div>

      {selected && !hasKey && <button type="button" className="vs-link" onClick={() => navigate({ kind: 'settings', section: 'images' })}>配置当前供应商密钥</button>}
      {error && (
        <div role="alert" className="vs-art-alert">
          <span>{error}</span>
          {selected ? (
            <StudioButton disabled={busy} onClick={() => void generate()}>重试生成</StudioButton>
          ) : null}
        </div>
      )}

      {mode === 'standalone' && cards && cards.length > 0 && onSelectCardIndex ? (
        <label>
          <span>应用目标卡片（当前已审母稿）</span>
          <select
            value={selectedCardIndex}
            disabled={busy}
            onChange={(e) => onSelectCardIndex(Number(e.target.value))}
          >
            {cards.map((c, idx) => (
              <option key={c.id || idx} value={idx}>
                第 {String(idx + 1).padStart(2, '0')} 张 · {c.title || '未命名卡片'}
                {c.image ? '（已有配图）' : ''}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {available.length && selected ? (
        <>
          <div className="vs-pair">
            <label>
              <span>图像供应商 / 锁定模型</span>
              <select value={selected.providerId} disabled={busy} onChange={(e) => setProvider(e.target.value as ImageProviderId)}>
                {available.map((p) => (
                  <option key={p.providerId} value={p.providerId}>
                    {p.providerId} / {p.model || DEFAULT_PROVIDER_MODELS[p.providerId]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>参考画面风格</span>
              <select value={scene} disabled={busy} onChange={(e) => setScene(e.target.value as keyof typeof artScenes)}>
                {Object.entries(artScenes).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </label>
          </div>

          <label>
            <span>自定义画面描述</span>
            <textarea
              rows={3}
              maxLength={800}
              value={description}
              disabled={busy}
              placeholder="留空时采用参考场景；可补充主体、光线、构图与配色。"
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          <label>
            <span>附上已审母稿原句（可选）</span>
            <select value={excerpt} disabled={busy} onChange={(e) => setExcerpt(e.target.value)}>
              <option value="">不附母稿原句</option>
              {excerpts.map((line) => (
                <option key={line} value={line}>{line}</option>
              ))}
            </select>
          </label>

          <label>
            <span>发送给 {selected.providerId} 的完整提示词（只读）</span>
            <textarea rows={4} readOnly value={visualArtPrompt(creative, selected?.providerId, savedAspect)} />
          </label>

          <small>不会自动调用模型；仅当您手动点击下方按钮确认后才发起 1 次生图请求，费用按供应商计价。</small>
          <div className="vs-actions" style={{ justifyContent: 'flex-start' }}>
            <StudioButton primary onClick={() => void generate()} disabled={busy || !hasKey}>
              <Icon name="sparkles" size={16} />
              <span>{busy ? '正在生成…' : '确认调用并生成一张'}</span>
            </StudioButton>
            {mode === 'standalone' ? (
              <StudioButton onClick={() => navigate({ kind: 'settings', section: 'images' })}>
                切换或管理图像模型
              </StudioButton>
            ) : null}
          </div>
        </>
      ) : (
        <div className="vs-hint vs-hint--warn">
          <div className="vs-hint-body">
            <strong>{sharedConfig ? '尚未配置可用的图像供应商密钥' : error ? '模型配置读取失败' : '正在读取图像供应商配置…'}</strong>
            <small>
              {sharedConfig
                ? '前往「模型与设置 → 图像模型」填写 OpenAI GPT Image 2.6 或其他图像供应商密钥后即可在此生成；也可在「图文卡片」直接上传本机图片。'
                : '请稍候…'}
            </small>
          </div>
          {sharedConfig ? (
            <StudioButton primary onClick={() => navigate({ kind: 'settings', section: 'images' })}>
              前往配置图像模型
            </StudioButton>
          ) : null}
        </div>
      )}
    </div>
  );

  if (mode === 'inline') {
    return (
      <div className="vs-art">
        <button type="button" className="vs-link" aria-expanded={open} onClick={() => setOpen(!open)}>
          使用已配置的 AI 图片供应商
        </button>
        {open ? formBody : null}
      </div>
    );
  }

  const previewUrl = lastResult?.url || currentImage;

  return (
    <div className="vs-grid">
      <section className="vs-paper" aria-label="AI 视觉素材生成">
        <header className="vs-section">
          <h2>
            <Icon name="sparkles" size={16} />
            <span>AI 视觉素材生成（复用当前已审母稿）</span>
          </h2>
          <span className="vs-badge vs-badge--neutral">需人工确认发起</span>
        </header>
        {formBody}
      </section>

      <section className="vs-paper vs-proof" aria-label="素材生成结果与关联预览">
        <header className="vs-section">
          <h2>
            <Icon name="image" size={16} />
            <span>目标卡片当前配图</span>
          </h2>
          <span className={previewUrl ? 'vs-badge vs-badge--ok' : 'vs-badge vs-badge--neutral'}>
            {lastResult
              ? `已生成：${lastResult.provider} / ${lastResult.model}`
              : previewUrl
                ? '已关联配图'
                : '尚未配图'}
          </span>
        </header>
        <div className="vs-cardwell">
          <div className="vs-art-preview-box">
            {previewUrl ? (
              <img src={previewUrl} alt="目标卡片当前配图预览" />
            ) : (
              <div>
                <Icon name="image" size={20} />
                <p style={{ marginTop: 8 }}>
                  生成后的配图将自动关联至所选卡片，可在「图文卡片」继续调整构图并导出 1080×1440 高清 PNG / ZIP。
                </p>
              </div>
            )}
          </div>
        </div>
        <footer className="vs-actions">
          <StudioButton onClick={() => navigate({ kind: 'article', id: scope.articleId })}>
            前往文章编辑管理封面
          </StudioButton>
          {onOpenCardsTab ? (
            <StudioButton primary onClick={onOpenCardsTab}>
              进入图文卡片查看效果
            </StudioButton>
          ) : null}
        </footer>
      </section>
    </div>
  );
}
