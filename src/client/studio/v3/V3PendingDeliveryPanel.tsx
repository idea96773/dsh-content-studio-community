import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { matchingLayout } from '@/shared/article-layout';
import type { AccountProfile } from '@/shared/accounts';
import type { ImageFile } from '@/shared/article-images';
import type { DeliveryList, DeliveryView, PendingLayoutOutput } from '@/shared/delivery';
import type { WewriteRpc } from '../../lib/rpc';
import { Icon } from '../../components/Icon';
import { useStore } from '../../store';
import { useAccountContext } from '../account-context';
import { Card, Empty, StudioButton } from '../ui';
import {
  articleMarkup,
  copyLayout,
  defaultLayout,
  htmlDocument,
  saveFile,
  visualThemes,
  type LayoutOptions,
} from '../VisualArticle';
import { zipFiles } from '../VisualCards';
import '../VisualStudio.css';
import {
  v3ApplyPendingLayout,
  v3DeliveryList,
  v3DeliveryRead,
  v3PendingOutput,
} from './api';
import './v3-workspace.css';
import { WechatDraftDelivery } from './WechatDraftDelivery';

function shortThemeName(_id: string, name: string): string {
  return name;
}

const ORDERED_THEMES = visualThemes;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function V3PendingDeliveryPanel({ articleId }: { articleId?: string }) {
  const accounts = useAccountContext();
  const { navigate } = useStore();
  const active = accounts?.directory.accounts.find(
    (a) => a.account_id === accounts.directory.current && a.status === 'active',
  );

  if (!accounts || !active) {
    return (
      <div className="v3-page" data-testid="v3-delivery-account-required">
        <header className="v3-hero">
          <div>
            <h1>待审稿排版与本地交付</h1>
            <p>请先选择工作账号，再查看该账号下的母稿并生成同版待外审 HTML 或富文本剪贴板内容。</p>
          </div>
        </header>
        <Card title="选择工作账号">
          <Empty icon="users">请选择工作账号以查看文章和排版。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'accounts' })}>
            前往账号管理
          </StudioButton>
        </Card>
      </div>
    );
  }

  return (
    <AccountPendingDelivery
      key={`${active.account_id}/${articleId ?? ''}`}
      account={active}
      rpc={accounts.strategyRpc}
      initialArticleId={articleId}
    />
  );
}

function AccountPendingDelivery({
  account,
  rpc,
  initialArticleId,
}: {
  account: AccountProfile;
  rpc: WewriteRpc;
  initialArticleId?: string;
}) {
  const accountId = account.account_id;
  const { navigate } = useStore();
  const { mutate } = useAccountContext()!;

  const [articles, setArticles] = useState<DeliveryList['items'] | null>(null);
  const [selectedId, setSelectedId] = useState(initialArticleId ?? '');
  const [view, setView] = useState<DeliveryView | null>(null);
  const [options, setOptions] = useState<LayoutOptions>(() => ({
    ...defaultLayout,
    theme: account.layoutTheme ?? defaultLayout.theme,
  }));
  const [previewData, setPreviewData] = useState<PendingLayoutOutput | null>(null);
  const [previewWidth, setPreviewWidth] = useState<396 | 375>(396);
  const [working, setWorking] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [clientResult, setClientResult] = useState('');
  const loadAbort = useRef<AbortController | null>(null);

  const refresh = useCallback(
    async (explicitId?: string, syncOptions = false) => {
      loadAbort.current?.abort();
      const controller = new AbortController();
      loadAbort.current = controller;
      setLoading(true);
      setError('');
      try {
        const list = await v3DeliveryList(rpc, accountId, controller.signal);
        if (controller.signal.aborted) return;
        setArticles(list.items);

        const targetId = explicitId || selectedId || list.items[0]?.id || '';
        if (!targetId) {
          setView(null);
          setPreviewData(null);
          return;
        }
        if (targetId !== selectedId) setSelectedId(targetId);

        const detail = await v3DeliveryRead(rpc, accountId, targetId, controller.signal);
        if (controller.signal.aborted) return;
        setView(detail);

        const saved = detail.layout;
        if (syncOptions || !previewData) {
          if (saved && saved.revision > 0) {
            setOptions({
              theme: saved.theme,
              fontSize: saved.fontSize,
              lineHeight: saved.lineHeight,
            });
          } else {
            setOptions({
              ...defaultLayout,
              theme: account.layoutTheme ?? detail.article.theme ?? defaultLayout.theme,
            });
          }
        }

        if (saved && saved.revision > 0) {
          const preview = await v3PendingOutput(
            rpc,
            {
              account_id: accountId,
              articleId: detail.article.id,
              sourceVersion: detail.sourceVersion,
              expectedLayoutRevision: saved.revision,
              format: 'preview',
            },
            controller.signal,
          );
          if (!controller.signal.aborted) setPreviewData(preview);
        } else {
          setPreviewData(null);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(errorMessage(err));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [rpc, accountId, selectedId, account.layoutTheme],
  );

  useEffect(() => {
    void refresh(initialArticleId, true);
    return () => loadAbort.current?.abort();
  }, [accountId, initialArticleId]);

  const savedLayout = view?.layout;
  const isApplied = Boolean(savedLayout && savedLayout.revision > 0 && matchingLayout(savedLayout, options));

  const renderedHtml = useMemo(() => {
    if (!view) return '';
    if (isApplied && previewData && previewData.sourceVersion === view.sourceVersion && previewData.layoutRevision === savedLayout?.revision) {
      return previewData.html;
    }
    return articleMarkup(
      { title: view.article.title, markdown: view.article.markdown },
      options,
      account.name,
    );
  }, [view, isApplied, previewData, savedLayout?.revision, options, account.name]);

  const previewSrcDoc = useMemo(
    () => (view ? htmlDocument(renderedHtml, view.article.title, true) : ''),
    [renderedHtml, view],
  );

  async function handleApplyLayout() {
    if (!view || working) return;
    setWorking(true);
    setError('');
    setClientResult('');
    try {
      const applied = await v3ApplyPendingLayout(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        sourceVersion: view.sourceVersion,
        expectedLayoutRevision: view.layout?.revision ?? 0,
        options: {
          theme: options.theme,
          fontSize: options.fontSize,
          lineHeight: options.lineHeight,
        },
      });
      // Re-read fresh sourceVersion and layoutRevision immediately per V3.1 contract
      const fresh = await v3DeliveryRead(rpc, accountId, view.article.id);
      setView(fresh);
      setArticles((prev) =>
        prev
          ? prev.map((row) =>
              row.id === fresh.article.id ? { ...row, layoutRevision: applied.revision } : row,
            )
          : prev,
      );
      const preview = await v3PendingOutput(rpc, {
        account_id: accountId,
        articleId: fresh.article.id,
        sourceVersion: fresh.sourceVersion,
        expectedLayoutRevision: applied.revision,
        format: 'preview',
      });
      setPreviewData(preview);
      setClientResult(
        `已应用待审排版方案 r${applied.revision}（${visualThemes.find((t) => t.id === applied.theme)?.name ?? applied.theme} · ${applied.fontSize}px / ${applied.lineHeight}×），预览与交付版本已对齐。`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  }

  async function handleOutput(format: 'clipboard' | 'html') {
    if (!view || !savedLayout || !isApplied || working) return;
    setWorking(true);
    setError('');
    setClientResult('');
    try {
      const out = await v3PendingOutput(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        sourceVersion: view.sourceVersion,
        expectedLayoutRevision: savedLayout.revision,
        format,
      });
      setPreviewData(out);
      if (format === 'clipboard') {
        // Formal rich-text clipboard (text/html + text/plain), never plain HTML source writeText
        await copyLayout(out.html);
        setClientResult(
          '富文本已复制，可粘贴到公众号后台。',
        );
      } else {
        saveFile(
          new Blob([htmlDocument(out.html, view.article.title)], { type: 'text/html;charset=utf-8' }),
          `${view.article.title}-待外审.html`,
        );
        setClientResult(
          '已下载 HTML 文件。',
        );
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  }

  async function handleExportImages() {
    if (!view || !savedLayout || !isApplied || working) return;
    setWorking(true);
    setError('');
    setClientResult('');
    try {
      const { files, missing } = await rpc.call<{ files: ImageFile[]; missing:string[] }>('delivery/pendingImages', {
        account_id: accountId,
        articleId: view.article.id,
        sourceVersion: view.sourceVersion,
        expectedLayoutRevision: savedLayout.revision,
      });
      const entries = Object.fromEntries(
        files.map((f) => [f.filename, Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))]),
      );
      if (missing.length) entries['缺图清单.txt'] = new TextEncoder().encode(missing.join('\n'));
      saveFile(zipFiles(entries), `${view.article.title}-配图.zip`);
      setClientResult(`已按正文顺序导出 ${files.length} 张编号配图包（ZIP）。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  }

  async function handleSaveAccountDefaultTheme() {
    setError('');
    try {
      await mutate('accounts/layoutTheme', {
        id: accountId,
        theme: options.theme,
        expected: account.layoutTheme ?? null,
      });
      setClientResult('已保存当前账号的新稿默认公众号排版主题。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const imageAssets = previewData?.imageAssets ?? [];
  const missingImages = previewData?.missingImages ?? 0;
  const activeThemeName = visualThemes.find((t) => t.id === options.theme)?.name ?? options.theme;

  return (
    <div className="v3-delivery-shell" data-testid="v3-pending-delivery-panel">
      {/* P05 紧凑单行上下文顶栏（释放首屏给主题色卡与手机长图预览） */}
      <header className="v3-delivery-bar">
        <div className="v3-delivery-bar__left">
          {view && (
            <>
              <StudioButton onClick={() => navigate({ kind: 'article', id: view.article.id })}>
                <Icon name="arrow-left" size={16} />
                <span>返回编辑精修</span>
              </StudioButton>
              <StudioButton data-testid="v3-goto-visual" onClick={() => navigate({ kind: 'visual', articleId: view.article.id })}>
                <Icon name="image" size={16} />
                <span>配图与双封面</span>
              </StudioButton>
              <StudioButton data-testid="v3-goto-distribution" onClick={() => navigate({ kind: 'delivery', articleId: view.article.id })}>
                <Icon name="send" size={16} />
                <span>多渠道分发</span>
              </StudioButton>
            </>
          )}
          <select
            className="v3-delivery-select"
            aria-label="选择待排版母稿"
            data-testid="v3-delivery-article-select"
            disabled={loading || working || !articles?.length}
            value={selectedId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              setClientResult('');
              void refresh(e.target.value, true);
            }}
          >
            {!articles?.length ? (
              <option value="">当前账号暂无文章</option>
            ) : (
              articles.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.title}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="v3-delivery-bar__right">
          {view && (
            <span className="v3-pill v3-pill--brand">
              母稿 v{view.statusSummary?.versionNumber ?? 1} · 排版 r{savedLayout?.revision ?? 0}
            </span>
          )}
          <StudioButton onClick={() => navigate({ kind: 'compose' })}>新建创作</StudioButton>
          <StudioButton disabled={loading || working} onClick={() => void refresh(selectedId, false)}>
            刷新状态
          </StudioButton>
        </div>
      </header>

      {error && (
        <div role="alert" className="v3-alert v3-alert--err v3-delivery-alert" data-testid="v3-delivery-error">
          <div>
            <strong>排版或交付操作未完成</strong>
            <div>{error}</div>
          </div>
          <div className="v3-toolbar">
            <StudioButton onClick={() => void refresh(selectedId, false)}>刷新最新母稿与修订</StudioButton>
            <StudioButton onClick={() => navigate({ kind: 'library' })}>前往资料库核对授权</StudioButton>
          </div>
        </div>
      )}

      {!view ? (
        <div className="v3-delivery-empty">
          <Card title={loading ? '正在读取母稿…' : '暂无可排版文章'}>
            {loading ? (
              <p className="v3-muted">正在加载当前账号文章与排版修订…</p>
            ) : (
              <Empty icon="layout-template">
                请先从素材起稿、已有标题直接写作，或在「已有母稿直接排版」中导入一份本地 Markdown。
              </Empty>
            )}
            {!loading && (
              <StudioButton primary onClick={() => navigate({ kind: 'compose' })}>
                前往创作或导入母稿
              </StudioButton>
            )}
          </Card>
        </div>
      ) : (
        <div className="v3-p05-layout">
          {/* 左控制与交付列（364px） */}
          <aside className="v3-p05-ctrl" aria-label="主题排版与待审交付控制">
            <section className="v3-p05-block" aria-label="公众号主题选择">
              <div className="v3-p05-head">
                <h2>公众号主题（{visualThemes.length} 套母版）</h2>
                <span className="v3-muted">当前：{activeThemeName}</span>
              </div>

              <div className="v3-swatch-grid">
                {ORDERED_THEMES.map((theme) => {
                  const active = options.theme === theme.id;
                  const isDefault = account.layoutTheme === theme.id;
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      className={active ? 'v3-swatch-card v3-swatch-card--active' : 'v3-swatch-card'}
                      aria-pressed={active}
                      data-testid={`v3-theme-${theme.id}`}
                      title={theme.name}
                      onClick={() => setOptions((prev) => ({ ...prev, theme: theme.id }))}
                    >
                      <span
                        className="v3-swatch-chip"
                        aria-hidden="true"
                        style={{ backgroundColor: theme.color || 'var(--cs-brand)' }}
                      >
                        <span className="v3-swatch-chip__dot" />
                      </span>
                      <span className="v3-swatch-meta">
                        <strong>{shortThemeName(theme.id, theme.name)}</strong>
                        <small>{isDefault ? '账号默认' : active ? '已选中' : '点击试看'}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 单行字号 / 行距 / 应用排版（全部留在一屏内） */}
            <section className="v3-p05-block" aria-label="正文版式参数">
              <div className="v3-p05-head">
                <h2>正文版式</h2>
                <button
                  type="button"
                  className="v3-link-btn"
                  disabled={working || account.layoutTheme === options.theme}
                  onClick={() => void handleSaveAccountDefaultTheme()}
                >
                  {account.layoutTheme === options.theme ? '已是账号默认主题' : '设为账号默认'}
                </button>
              </div>

              <div className="v3-typo-row">
                <select
                  aria-label="正文字号"
                  value={options.fontSize}
                  onChange={(e) => setOptions((prev) => ({ ...prev, fontSize: Number(e.target.value) }))}
                >
                  {[14, 15, 16, 17, 18, 20].map((n) => (
                    <option key={n} value={n}>
                      字号 {n}px
                    </option>
                  ))}
                </select>
                <select
                  aria-label="正文行距"
                  value={options.lineHeight}
                  onChange={(e) => setOptions((prev) => ({ ...prev, lineHeight: Number(e.target.value) }))}
                >
                  {[1.6, 1.75, 1.85, 2, 2.2].map((n) => (
                    <option key={n} value={n}>
                      行距 {n}×
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={isApplied ? 'v3-apply-btn v3-apply-btn--done' : 'cs-button cs-primary v3-apply-btn'}
                  data-testid="v3-apply-layout"
                  disabled={working || isApplied}
                  onClick={() => void handleApplyLayout()}
                >
                  {isApplied ? '已应用' : '应用待审排版方案'}
                </button>
              </div>
            </section>

            {/* 主交付绿卡：待审稿同版交付（正式 text/html 剪贴板 + HTML + 配图包） */}
            <section className="v3-deliver-card" aria-label="同版预览与本地待审交付">
              <div className="v3-deliver-card__head">
                <h3>待审稿同版交付（交公司外审）</h3>
                <span className="v3-pill v3-pill--brand">同源锁定</span>
              </div>

              <button
                type="button"
                className="cs-button cs-primary v3-deliver-primary"
                data-testid="v3-copy-rich-html"
                disabled={working || !isApplied}
                onClick={() => void handleOutput('clipboard')}
              >
                <Icon name="copy" size={16} />
                <span>复制待审富文本</span>
              </button>

              <div className="v3-deliver-sub">
                <StudioButton disabled={working || !isApplied} onClick={() => void handleOutput('html')}>
                  <span data-testid="v3-export-pending-html">导出待审 HTML</span>
                </StudioButton>
                <StudioButton disabled={working || !isApplied} onClick={() => void handleExportImages()}>
                  导出配图包
                </StudioButton>
              </div>

              <WechatDraftDelivery key={view.article.id} rpc={rpc} account={accountId} accountName={account.name} article={view.article.id}
                preview={previewData} applied={isApplied && previewData?.sourceVersion===view.sourceVersion && previewData?.layoutRevision===savedLayout?.revision}/>
              {clientResult && (
                <div role="status" className="v3-deliver-ok" data-testid="v3-delivery-result">
                  {clientResult}
                </div>
              )}

              {!isApplied && (
                <div className="v3-deliver-hint" role="status" data-testid="v3-trial-notice">
                  当前为试看效果，请先点击上方「应用待审排版方案」锁定修订后再复制或导出。
                </div>
              )}

              {(missingImages > 0 || imageAssets.length === 0) && (
                <div className="v3-deliver-gap" role="status" data-testid="v3-image-gap-notice">
                  {missingImages > 0
                    ? `检测到 ${missingImages} 处配图待补齐，可先导出本地待审稿。`
                    : '当前正文暂无配图，可直接导出待审稿交外审。'}
                </div>
              )}
            </section>

          </aside>

          {/* 右侧居中微信手机预览舞台（Substack 风格中性灰舞台） */}
          <section className="v3-p05-stage" aria-label="微信手机长图预览舞台">
            <div className="v3-p05-stage__bar">
              <div className="v3-segmented" role="tablist" aria-label="手机预览宽度">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewWidth === 396}
                  onClick={() => setPreviewWidth(396)}
                >
                  390px 手机预览
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewWidth === 375}
                  onClick={() => setPreviewWidth(375)}
                >
                  375px 窄屏检验
                </button>
              </div>
              <span className="v3-muted">
                {isApplied
                  ? '已应用排版'
                  : '试看预览 · 点击左侧「应用待审排版方案」锁定修订'}
              </span>
            </div>

            <div className="v3-p05-stage__scroll">
              <div className="v3-phone-shell" style={{ width: previewWidth }}>
                <div className="v3-phone-chrome">
                  <span>‹ 微信公众号文章预览</span>
                  <span>···</span>
                </div>
                <iframe
                  className="v3-preview-frame v3-preview-frame--phone"
                  sandbox=""
                  title={`${view.article.title} 待审稿预览`}
                  data-testid="v3-pending-preview-frame"
                  srcDoc={previewSrcDoc}
                />
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
