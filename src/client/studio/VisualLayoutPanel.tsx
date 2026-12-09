import { matchingLayout, type AppliedLayout } from '../../shared/article-layout';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { WewriteRpc } from '../lib/rpc';
import type { ArticleImageAsset, ArticleImageSummary, ImageFile } from '../../shared/article-images';
import type { RenderHealth } from '../../shared/render-health';
import { zipFiles } from './VisualCards';
import { Icon } from '../components/Icon';
import { StudioButton } from './ui';
import {
  articleMarkup,
  copyLayout,
  defaultLayout,
  htmlDocument,
  saveFile,
  specimen,
  visualThemes,
  type LayoutOptions,
  type Publication,
} from './VisualArticle';

type Preview = {
  html: string;
  missingImages?: number;
  imageAssets?: ArticleImageAsset[];
  imageSummary?: ArticleImageSummary;
  metrics?: RenderHealth;
  artifactHash?: string;
};
type Scope = { account_id: string; articleId: string; sourceVersion: string };

function formatKb(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function classifyError(message: string): 'conflict' | 'missing' | 'rights' | 'approval' | 'generic' {
  if (/layout-version-conflict|article-version-conflict|冲突|修订|已变化|不一致/i.test(message)) return 'conflict';
  if (/missing-images|缺少|缺图|本地快照/i.test(message)) return 'missing';
  if (/visual-rights|视觉.*授权|撤权|许可/i.test(message)) return 'rights';
  if (/approval-required|签核|审核/i.test(message)) return 'approval';
  return 'generic';
}

export function VisualLayoutPanel({
  article,
  brand,
  options,
  change,
  remember,
  defaultTheme,
  verify,
  notify,
  rpc,
  scope,
  applied,
  onApplied,
  onOutputRecorded,
  onRefresh,
  onOpenLibrary,
  onOpenReview,
}: {
  applied?: AppliedLayout;
  scope?: Scope;
  rpc?: WewriteRpc;
  article: Publication;
  brand: string;
  options: LayoutOptions;
  change(next: LayoutOptions): void;
  remember(): void;
  defaultTheme: string;
  verify?: () => Promise<void>;
  notify(message: string): void;
  onApplied?: (saved: AppliedLayout) => void;
  onOutputRecorded?: (kind: 'html' | 'clipboard') => void;
  onRefresh?: () => void;
  onOpenLibrary?: () => void;
  onOpenReview?: () => void;
}) {
  const [working, setWorking] = useState(false);
  const thumbnails = useMemo(
    () =>
      visualThemes.map((theme) =>
        htmlDocument(articleMarkup(specimen, { ...defaultLayout, theme: theme.id }, '阅读笔记'), specimen.title, true),
      ),
    [],
  );
  const accountId = scope?.account_id;
  const articleId = scope?.articleId;
  const sourceVersion = scope?.sourceVersion;
  const request = useMemo(
    () =>
      accountId && articleId && sourceVersion
        ? { account_id: accountId, articleId, sourceVersion, theme:options.theme,fontSize:options.fontSize,lineHeight:options.lineHeight }
        : undefined,
    [accountId, articleId, sourceVersion, options],
  );
  const [proof, setProof] = useState<{ request: typeof request; preview?: Preview; error?: string }>();
  const lifetime = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!request || !rpc) return;
    const controller = new AbortController();
    lifetime.current = controller;
    rpc
      .call<Preview>('delivery/visualPreview', request, controller.signal)
      .then((preview) => {
        if (!controller.signal.aborted) setProof({ request, preview });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setProof({ request, error: error instanceof Error ? error.message : String(error) });
        }
      });
    return () => controller.abort();
  }, [rpc, request, retry]);

  const current = proof?.request === request ? proof : undefined;
  const html = useMemo(
    () => (request ? current?.preview?.html ?? '' : articleMarkup(article, options, brand)),
    [request, current, article, options, brand],
  );
  const frame = useMemo(() => htmlDocument(html, article.title, true), [html, article.title]);
  const missing = current?.preview?.missingImages ?? 0;
  const [savedLayout, setSavedLayout] = useState(applied);
  const [actionError, setActionError] = useState('');
  useEffect(() => {
    setSavedLayout(applied);
    setActionError('');
  }, [applied?.revision, articleId, sourceVersion]);
  const isApplied = !!savedLayout?.revision && matchingLayout(savedLayout, options);
  const hasUnappliedChanges = Boolean(scope && savedLayout && !isApplied);

  async function apply() {
    if (!rpc || !scope || !savedLayout || working) return;
    setWorking(true);
    setActionError('');
    try {
      const saved = await rpc.call<AppliedLayout>('delivery/applyLayout', {
        ...scope,
        expectedLayoutRevision: savedLayout.revision,
        options: { theme: options.theme, fontSize: options.fontSize, lineHeight: options.lineHeight },
      });
      setSavedLayout(saved);
      onApplied?.(saved);
      notify(`已正式应用排版方案 r${saved.revision}（${visualThemes.find((t) => t.id === saved.theme)?.name ?? saved.theme} · ${saved.fontSize}px / ${saved.lineHeight}×）。`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setActionError(message);
      notify(message);
    } finally {
      setWorking(false);
    }
  }
  const canOutput = isApplied && !!verify && !!html && !missing && !working;
  const activeThemeName = visualThemes.find((t) => t.id === options.theme)?.name ?? options.theme;

  const images = current?.preview?.imageSummary;
  const metrics = current?.preview?.metrics;
  const missingRefs = images?.missingRefs ?? [];
  const hasEmbeddedImages = (metrics?.base64ImageCount ?? 0) > 0 || (images?.resolvedCount ?? 0) > 0;

  async function exportImages() {
    const signal = lifetime.current?.signal;
    if (!canOutput || !scope || !rpc || !signal || signal.aborted || !savedLayout) return;
    setWorking(true);
    setActionError('');
    try {
      await verify();
      if (signal.aborted) return;
      const { files } = await rpc.call<{ files: ImageFile[] }>(
        'delivery/exportImages',
        { ...scope, expectedLayoutRevision: savedLayout.revision },
        signal,
      );
      if (signal.aborted) return;
      const entries = Object.fromEntries(
        files.map((f) => [f.filename, Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))]),
      );
      saveFile(zipFiles(entries), article.title + '-配图.zip');
      notify('已按正文出现顺序导出 ' + files.length + ' 张编号配图包（ZIP）。');
    } catch (error) {
      if (!signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        setActionError(message);
        notify(message);
      }
    } finally {
      setWorking(false);
    }
  }

  async function output(copy: boolean) {
    const signal = lifetime.current?.signal;
    if (!canOutput || !request || !rpc || !signal || signal.aborted) return;
    setWorking(true);
    setActionError('');
    try {
      await verify();
      if (signal.aborted) return;
      const fresh = await rpc.call<Preview>(
        'delivery/layoutOutput',
        { ...scope, expectedLayoutRevision: savedLayout!.revision, format: copy ? 'clipboard' : 'html' },
        signal,
      );
      if (signal.aborted) return;
      setProof({ request, preview: fresh });
      if (fresh.missingImages) return;
      if (copy) {
        await copyLayout(fresh.html);
        onOutputRecorded?.('clipboard');
        notify('已写入浏览器剪贴板（仅代表本机复制成功，粘贴至公众号后台后请逐项核对排版与配图）。');
      } else {
        saveFile(new Blob([htmlDocument(fresh.html, article.title)], { type: 'text/html;charset=utf-8' }), article.title + '.html');
        onOutputRecorded?.('html');
        notify('已导出本篇正式排版完整 HTML 文件（含 viewport 与 CSP）。');
      }
    } catch (e) {
      if (!signal.aborted) {
        const message = e instanceof Error ? e.message : String(e);
        setActionError(message);
        setProof({ request, error: message });
      }
    } finally {
      setWorking(false);
    }
  }

  const displayedError = actionError || current?.error || '';
  const errorKind = displayedError ? classifyError(displayedError) : undefined;

  return (
    <div className="vs-grid">
      <section className="vs-paper" aria-label="公众号主题与排版设置">
        <header className="vs-section">
          <h2>
            <Icon name="palette" size={16} />
            <span>公众号主题（{visualThemes.length} 套母版）</span>
          </h2>
          <span className="vs-badge vs-badge--ok">当前：{activeThemeName}</span>
        </header>

        <div className="vs-themes">
          {visualThemes.map((theme, i) => (
            <button
              key={theme.id}
              type="button"
              className="vs-theme"
              aria-pressed={options.theme === theme.id}
              onClick={() => change({ ...options, theme: theme.id })}
            >
              <span className="vs-mini" aria-hidden="true">
                <iframe tabIndex={-1} sandbox="" title={theme.name + '缩略图'} srcDoc={thumbnails[i]} />
              </span>
              <span className="vs-theme-meta">
                <span>{theme.name}</span>
                {defaultTheme === theme.id ? <small className="vs-theme-default">默认</small> : null}
              </span>
            </button>
          ))}
        </div>

        <div className="vs-fields">
          <h3>正文版式参数</h3>
          <div className="vs-pair">
            <label>
              <span>字号</span>
              <select value={options.fontSize} onChange={(e) => change({ ...options, fontSize: Number(e.target.value) })}>
                {[14, 15, 16, 17, 18, 20].map((n) => (
                  <option key={n} value={n}>{n} px</option>
                ))}
              </select>
            </label>
            <label>
              <span>行距</span>
              <select value={options.lineHeight} onChange={(e) => change({ ...options, lineHeight: Number(e.target.value) })}>
                {[1.6, 1.75, 1.85, 2, 2.2].map((n) => (
                  <option key={n} value={n}>{n} 倍</option>
                ))}
              </select>
            </label>
          </div>
          <div className="vs-actions" style={{ justifyContent: 'flex-start' }}>
            {scope && (
              <StudioButton primary disabled={working || isApplied} onClick={() => void apply()}>
                {isApplied ? '本篇已应用 · r' + savedLayout?.revision : '应用到本篇'}
              </StudioButton>
            )}
            {scope && savedLayout && savedLayout.revision > 0 && !isApplied && (
              <StudioButton
                disabled={working}
                onClick={() => change({ theme: savedLayout.theme, fontSize: savedLayout.fontSize, lineHeight: savedLayout.lineHeight })}
              >
                恢复已应用方案（r{savedLayout.revision}）
              </StudioButton>
            )}
            <StudioButton
              onClick={remember}
              disabled={defaultTheme === options.theme || !visualThemes.some((theme) => theme.id === options.theme)}
            >
              <Icon name="bookmark" size={16} />
              <span>{defaultTheme === options.theme ? '已是当前账号默认主题' : '设为账号默认主题'}</span>
            </StudioButton>
          </div>
        </div>
      </section>

      <section className="vs-paper vs-proof" aria-label="手机实时预览与导出">
        <header className="vs-section">
          <h2>
            <Icon name="smartphone" size={16} />
            <span>手机实时预览</span>
          </h2>
          {verify ? (
            <span className={isApplied ? 'vs-badge vs-badge--ok' : 'vs-badge vs-badge--warn'} data-testid="vs-proof-mode-badge">
              {isApplied ? `正式排版 · 已应用 r${savedLayout?.revision}` : `临时试看 · 尚未应用（当前 r${savedLayout?.revision ?? 0}）`}
            </span>
          ) : (
            <span className="vs-badge vs-badge--warn">主题示例 · 仅预览</span>
          )}
        </header>

        {hasUnappliedChanges && (
          <div role="status" className="vs-hint vs-hint--warn vs-inline-banner" data-testid="vs-trial-banner">
            <div className="vs-hint-body">
              <strong>当前处于排版试看状态，尚未应用到本篇</strong>
              <small>调整主题、字号或行距仅影响右侧试看；请点击左侧「应用到本篇」确认正式方案后再导出或复制。</small>
            </div>
          </div>
        )}

        {displayedError && (
          <div role="alert" className="vs-status vs-status--err vs-inline-banner" data-testid="vs-layout-error">
            <div className="vs-hint-body">
              <strong>{errorKind === 'conflict' ? '母稿或排版版本已发生变化' : '排版操作未完成'}</strong>
              <small>{displayedError}</small>
            </div>
            <div className="vs-actions">
              {errorKind === 'conflict' && onRefresh && (
                <StudioButton onClick={onRefresh}>刷新最新母稿与排版</StudioButton>
              )}
              {(errorKind === 'missing' || errorKind === 'rights') && onOpenLibrary && (
                <StudioButton onClick={onOpenLibrary}>前往资料库处理</StudioButton>
              )}
              {errorKind === 'approval' && onOpenReview && (
                <StudioButton onClick={onOpenReview}>前往人工审核</StudioButton>
              )}
              <StudioButton onClick={() => { setActionError(''); setRetry((n) => n + 1); }}>重新核对</StudioButton>
            </div>
          </div>
        )}
        {(missing > 0 || missingRefs.length > 0) && (
          <div role="status" className="vs-hint vs-hint--warn vs-inline-banner" data-testid="vs-missing-images-banner">
            <div className="vs-hint-body">
              <strong>{Math.max(missing, missingRefs.length)} 处正文配图缺少本地快照，补全后可复制或导出</strong>
              {missingRefs.length > 0 && <small>缺失引用：{missingRefs.join('、')}</small>}
            </div>
            <div className="vs-actions">
              {onOpenLibrary && <StudioButton onClick={onOpenLibrary}>前往资料库补全</StudioButton>}
              <StudioButton onClick={() => setRetry((n) => n + 1)}>重新核对配图</StudioButton>
            </div>
          </div>
        )}

        <div className="vs-proofwell">
          <div className="vs-phone-shell">
            <iframe className="vs-frame" title="手机正文预览" sandbox="" srcDoc={frame} />
          </div>
        </div>

        {scope && (images || metrics) && (
          <section className="vs-health" data-testid="vs-render-health" aria-label="配图与渲染体检">
            <div className="vs-health__row">
              <span>
                <strong>正文配图</strong>：{images ? `引用 ${images.totalReferenced} 张 / 已解析 ${images.resolvedCount} 张` : `内嵌 ${metrics?.base64ImageCount ?? 0} 张`}
              </span>
              {metrics && (
                <span>
                  <strong>解码体积</strong>：{formatKb(metrics.base64TotalBytes)}
                  {images ? `（编码载荷约 ${formatKb(images.totalBase64EstimateBytes)}）` : ''}
                </span>
              )}
              {metrics && (metrics.externalImageCount > 0 || metrics.externalLinkCount > 0) && (
                <span>
                  外链图 {metrics.externalImageCount} · 外链 {metrics.externalLinkCount}
                </span>
              )}
            </div>
            {hasEmbeddedImages && (
              <p className="vs-health__notice" data-testid="vs-base64-notice">
                <Icon name="triangle-alert" size={12} />
                <span>
                  内嵌图片兼容性提示：当前正文包含本地 Base64 内嵌图。不同浏览器及微信公众号后台对剪贴板 Base64 图片的接收行为可能存在差异，粘贴至后台后请逐张人工核对；建议同时下载「编号配图包」以备手工补图。
                </span>
              </p>
            )}
            {metrics && metrics.lintErrors.length > 0 && (
              <p className="vs-health__err" role="alert">渲染体检阻断项：{metrics.lintErrors.join('；')}</p>
            )}
          </section>
        )}

        {!verify ? (
          <p className="vs-specimen-note">
            当前为示例内容预览，仅用于直观比较 8 套公众号主题样式；导入并签核真实母稿后才可复制排版或导出 HTML。
          </p>
        ) : null}

        <footer className="vs-actions">
          {!!images?.totalReferenced && (
            <StudioButton
              disabled={!canOutput || images.resolvedCount !== images.totalReferenced}
              onClick={() => void exportImages()}
            >
              <Icon name="package" size={16} />
              <span>下载配图包（{images.totalReferenced} 张）</span>
            </StudioButton>
          )}
          <StudioButton disabled={!canOutput} onClick={() => void output(false)}>
            导出 HTML
          </StudioButton>
          <StudioButton primary disabled={!canOutput} onClick={() => void output(true)}>
            <Icon name="copy" size={16} />
            <span>{working ? '处理中…' : '复制排版'}</span>
          </StudioButton>
        </footer>
      </section>
    </div>
  );
}
