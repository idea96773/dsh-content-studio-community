import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import { articleLayout } from '@/shared/article-layout';
import type { RewriteDecision } from '@/shared/article-rewrite';
import type { PushDraftResult, RunParams } from '@/shared/contract';
import type { DeliveryView, ReviewState } from '@/shared/delivery';
import type { GateReportView } from '../components/GateReport';
import { gateStatusForArticle } from '../lib/gate';
import { countWords } from '../lib/format';
import { pushOutcomeToToast } from '../lib/push-outcome';
import { describeRpcFailure } from '../lib/rpc';
import { articleStatusBadge, CodeChip, ErrorNote, SkeletonBlock, StatusBadge } from '../components/bits';
import { ScheduleForm } from '../components/ScheduleForm';
import { EditorWorkbench } from '../components/editor/EditorWorkbench';
import { PreviewCanvas } from '../components/editor/PreviewCanvas';
import { StatusStrip } from '../components/editor/StatusStrip';
import { EditorHeadActions } from '../components/editor/EditorHeadActions';
import type { EditorView } from '../components/editor/EditorHeadActions';
import { CoverControl } from '../components/editor/CoverControl';
import { DEFAULT_RATIO, EditorSplitter, splitColumns } from '../components/editor/Splitter';
import { useArticleDoc } from '../components/editor/useArticleDoc';
import { GateOverlayPanel } from '../components/GateOverlayPanel';
import { ArticleDownload } from '../components/editor/ArticleDownload';
import { ManuscriptHistoryView } from '../components/editor/ManuscriptHistoryView';
import { ManuscriptConfirm } from '../components/editor/ManuscriptConfirm';
import { themeName } from '../components/editor/ThemePicker';
import { Icon } from '../components/Icon';
import { useAccountContext } from '../studio/account-context';
import { useStore } from '../store';
import { useCreationMode } from './creation-mode';

const REVIEW_STATE_LABEL: Record<ReviewState, { label: string; tone: 'ok' | 'warn' | 'err' | 'neutral' }> = {
  pending: { label: '待审核', tone: 'neutral' },
  approved: { label: '已签核', tone: 'ok' },
  changes: { label: '需修改', tone: 'warn' },
  judgment: { label: '待人工判断', tone: 'warn' },
  stale: { label: '已改稿 · 需重签', tone: 'warn' },
  blocked: { label: '来源需复核', tone: 'err' },
};

/**
 * 编辑器（DESIGN §9.4 + uiux-workbench-delta §1-6/§1-7）：v0.2 起嵌入工作区主区。
 * 页头单行（rail toggle/下拉 + 标题 + 状态 | 三视图分段 + ⋯管理 + 推草稿箱 ▾ CTA）→ 主区三视图（仅编辑/双栏可拖/仅预览缩放档）
 * → StatusStrip（含门禁 chip 入口）+ GateOverlayPanel 右缘滑出（非模态）。保存状态唯一出口 = StatusStrip 右侧。
 */

const VIEW_STORAGE_KEY = 'ww.editor.view';
const SPLIT_STORAGE_KEY = 'ww.editor.split';

function readStoredView(): EditorView | undefined {
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    return raw === 'edit' || raw === 'split' || raw === 'preview' ? raw : undefined;
  } catch {
    return undefined;
  }
}

function readStoredSplit(): number {
  try {
    const raw = Number.parseFloat(window.localStorage.getItem(SPLIT_STORAGE_KEY) ?? '');
    return Number.isFinite(raw) && raw > 0.15 && raw < 0.85 ? raw : DEFAULT_RATIO;
  } catch {
    return DEFAULT_RATIO;
  }
}
export function EditorPanel({
  articleId,
  leading,
  gateOpen,
  onGateOpenChange,
}: {
  articleId: string;
  leading: ReactNode;
  gateOpen: boolean;
  onGateOpenChange: (open: boolean) => void;
}) {
  const store = useStore();
  const { rpc, navigate, narrow, refreshSnapshot, toast, t, snapshot, startGeneration } = store;
  const { studio, focusMode, toggleFocusMode } = useCreationMode();
  const accountCtx = useAccountContext();
  const activeAccountId = accountCtx?.directory.current ?? null;
  const inNamedAccount = Boolean(activeAccountId);

  const doc = useArticleDoc(rpc, articleId);
  const { article } = doc;
  const [deliveryView, setDeliveryView] = useState<DeliveryView | undefined>();
  const [coverOpenInFocus, setCoverOpenInFocus] = useState(false);
  const [riskDrawerOpen, setRiskDrawerOpen] = useState(false);

  const strategyRpc = accountCtx?.strategyRpc;
  useEffect(() => {
    setDeliveryView(undefined);
    if (!activeAccountId || !strategyRpc || !article?.id) return;
    const controller = new AbortController();
    strategyRpc
      .call<DeliveryView>('delivery/read', { account_id: activeAccountId, articleId: article.id }, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        if (next.account_id === activeAccountId && next.article.id === article.id) {
          setDeliveryView(next);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDeliveryView(undefined);
      });
    return () => controller.abort();
  }, [activeAccountId, strategyRpc, article?.id, article?.updatedAt, article?.layout?.revision]);

  const [view, setView] = useState<EditorView>(readStoredView() ?? (narrow ? 'edit' : 'split'));
  const [compactSplit, setCompactSplit] = useState(false);
  const [splitRatio, setSplitRatio] = useState(readStoredSplit);
  const [zoom, setZoom] = useState(1);
  const [pushing, setPushing] = useState(false);
  const [gateBlockOpen, setGateBlockOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [documentError, setDocumentError] = useState('');
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const pendingAction = useRef<AbortController>();
  useEffect(() => () => pendingAction.current?.abort(), [rpc, articleId]);

  async function prepareDocument(action: 'history' | 'reload' | 'edit') {
    if (pendingAction.current) return;
    const request = new AbortController();
    pendingAction.current = request;
    setDocumentBusy(true);
    setDocumentError('');
    try {
      if (action === 'history') await doc.finishEdits();
      else await doc.reloadSaved();
      if (request.signal.aborted) return;
      setHistoryOpen(action === 'history');
      setDiscardConfirm(false);
      onGateOpenChange(false);
    } catch (e) {
      if (request.signal.aborted) return;
      setDiscardConfirm(false);
      setDocumentError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!request.signal.aborted) {
        pendingAction.current = undefined;
        setDocumentBusy(false);
      }
    }
  }

  const gateReport: GateReportView | undefined = undefined; // 契约 v0.1 RunSummary 无 gates 步明细，分数/规则型报告待扩展后接入

  const gateStatus = useMemo(() => {
    const runs = snapshot.status === 'ready' ? snapshot.data.runs : [];
    return gateStatusForArticle(runs, { id: articleId, lastRunId: article?.lastRunId });
  }, [snapshot, articleId, article]);

  // 公众号凭据就绪判据与 StartupCard 一致；未就绪只拦推送、不影响出稿。
  const wechatReady =
    snapshot.status === 'ready' &&
    (snapshot.data.config.credentials['WEWRITE_WECHAT_SECRET']?.configured ?? false) &&
    snapshot.data.config.settings.wechatAppId.length > 0;

  async function pushDraft() {
    if (!article || pushing) return;
    setPushing(true);
    try {
      // v0.5.6：推送结果是数据面 union（失败不再抛 RPC 异常），分类/出路在 failure 里。
      const result = await rpc.call<PushDraftResult>('wechat/pushDraft', { articleId: article.id });
      // 数据面不再需要 describeRpcFailure 兜底；网络层异常仍走 catch 的通用文案。
      toast.push(pushOutcomeToToast(result, { navigate: () => navigate({ kind: 'settings' }) }));
      if (result.ok) await refreshSnapshot();
    } catch (error) {
      const failure = describeRpcFailure(error);
      toast.push({
        kind: 'error',
        title: failure.title,
        detail: failure.hint,
        actionLabel: failure.ipWhitelist ? t('action.goSettingsProxy') : undefined,
        onAction: failure.ipWhitelist ? () => navigate({ kind: 'settings' }) : undefined,
      });
    } finally {
      setPushing(false);
    }
  }

  function requestPush() {
    if (!article) return;
    if (gateStatus.blocking) {
      setGateBlockOpen(true);
      return;
    }
    void pushDraft();
  }

  async function runFix() {
    if (!article) return;
    setFixing(true);
    const params: RunParams = {
      topicMode: 'fixed',
      topic: article.title,
      theme: article.theme,
      // 不传 imageCount：宿主缺省按 1 跑（DEFAULT_IMAGE_COUNT）→ 修复运行必产封面；此前传 0 会产出无封面稿，推草稿箱永远被门禁卡死。
    };
    await startGeneration(params, article.title);
    setFixing(false);
  }

  async function submitSchedule(request: { name: string; rrule: string; timeZone: string }) {
    if (!article) return;
    setScheduleBusy(true);
    try {
      await rpc.call('schedule/save', {
        name: request.name,
        rrule: request.rrule,
        timeZone: request.timeZone,
        params: { topicMode: 'fixed', topic: article.title, theme: article.theme },
        enabled: true,
      });
      toast.push({ kind: 'success', title: '已排期', detail: '到点自动跑稿；推送草稿箱要手动执行。' });
      setScheduleOpen(false);
      await refreshSnapshot();
    } catch (error) {
      toast.push({ kind: 'error', title: '排期失败', detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setScheduleBusy(false);
    }
  }

  function persistLocal(key: string, value: string): void {
    // 持久化失败（隐私模式等）仅影响下次默认值，忽略即可。
    try {
      window.localStorage.setItem(key, value);
    } catch { /* noop */ }
  }

  function changeView(next: EditorView) {
    setCompactSplit(narrow && next === 'split');
    setView(next);
    persistLocal(VIEW_STORAGE_KEY, next);
  }

  function changeSplit(ratio: number) {
    setSplitRatio(ratio);
    persistLocal(SPLIT_STORAGE_KEY, String(ratio));
  }

  const effectiveView = narrow && view === 'split' && !compactSplit ? 'edit' : view;
  const { setTrialTheme } = doc;
  useEffect(() => {
    if (effectiveView === 'edit') setTrialTheme(undefined);
  }, [effectiveView, setTrialTheme]);

  if (historyOpen && !documentBusy) {
    return <ManuscriptHistoryView rpc={rpc} id={articleId} leading={leading} editorError={documentError} onClose={() => void prepareDocument('edit')}
      reloadSaved={async () => { await doc.reloadSaved(); await refreshSnapshot(); }} />;
  }
  if (documentBusy && !discardConfirm) {
    return <div className="ww-editor-page ww-editor-page--padded" role="status">正在核对已保存的母稿…</div>;
  }

  if (doc.loadError) {
    return (
      <div className="ww-editor-page ww-editor-page--padded">
        <ErrorNote title="文章加载失败。" hint={doc.loadError} action={<Button variant="outline" size="sm" onClick={doc.retryLoad}>重试</Button>} />
      </div>
    );
  }

  if (!article) {
    return (
      <div className="ww-editor-page ww-editor-page--padded" aria-busy="true"><SkeletonBlock lines={6} /></div>
    );
  }

  const badge = articleStatusBadge(article.status);
  const model = snapshot.status === 'ready' ? snapshot.data.config.settings.llmDefault.model : undefined;
  const accountDefault = snapshot.status === 'ready' ? snapshot.data.config.settings.defaultTheme : undefined;
  const currentLayout = deliveryView?.layout ?? articleLayout(article);
  const versionNumber = article.versionNumber ?? deliveryView?.statusSummary?.versionNumber ?? 1;
  const reviewMeta = deliveryView ? REVIEW_STATE_LABEL[deliveryView.reviewState] : undefined;
  const imageSummary = article.imageSummary;
  const totalImages = imageSummary?.totalReferenced ?? article.bodyImageIds.length;
  const resolvedImages = imageSummary?.resolvedCount ?? article.bodyImageIds.length;
  const missingImages = imageSummary?.missingRefs.length ?? 0;

  const decideRewrite = (request: RewriteDecision) =>
    doc.decideRewrite(
      inNamedAccount && request.action === 'apply'
        ? { ...request, mode: 'pending-external-review' }
        : request,
    );

  const downloadControl = (
    <ArticleDownload
      article={article}
      rpc={rpc}
      finishEdits={doc.finishEdits}
      trial={doc.trialTheme !== undefined && doc.trialTheme !== doc.theme}
      previewIssue={doc.previewIssue}
    />
  );

  return (
    <div className={focusMode ? 'ww-editor-page ww-editor-page--focus' : 'ww-editor-page'}>
      <header className="ww-editor-head">
        <div className="ww-editor-head__main">
          {leading}
          <h2 className="ww-editor-head__title" title={article.title}>{article.title}</h2>
          <span className="cs-ed-ver-chip" data-testid="ww-editor-version" title="当前母稿版本与正式排版修订">
            v{versionNumber} · r{currentLayout.revision}
          </span>
          {inNamedAccount && reviewMeta ? (
            <button
              type="button"
              className={`cs-ed-review-pill cs-ed-review-pill--${reviewMeta.tone}`}
              data-testid="ww-editor-review-state"
              title="点击前往待审稿排版与风险核对"
              onClick={() => navigate({ kind: 'layout', articleId: article.id })}
            >
              <Icon name={reviewMeta.tone === 'ok' ? 'shield-check' : 'shield-alert'} size={12} />
              <span>{deliveryView?.approved ? reviewMeta.label : '待外审交付'}</span>
            </button>
          ) : (
            <StatusBadge tone={badge.tone} label={badge.label} />
          )}
          {(focusMode || inNamedAccount) && (
            <button
              type="button"
              className={article.coverImageId ? 'cs-ed-cover-chip cs-ed-cover-chip--ok' : 'cs-ed-cover-chip'}
              data-testid="ww-focus-cover-toggle"
              aria-expanded={coverOpenInFocus}
              title={article.coverImageId ? '查看或更换封面图' : '按需配置封面图（不阻断精修）'}
              onClick={() => setCoverOpenInFocus((open) => !open)}
            >
              <Icon name="image" size={12} />
              <span>{article.coverImageId ? '封面' : '封面'}</span>
            </button>
          )}
          {inNamedAccount && deliveryView && deliveryView.findings.length > 0 && (
            <button
              type="button"
              className="cs-ed-cover-chip cs-ed-cover-chip--warn"
              data-testid="ww-editor-risk-toggle"
              aria-expanded={riskDrawerOpen}
              onClick={() => setRiskDrawerOpen((open) => !open)}
            >
              <Icon name="shield-alert" size={12} />
              <span>风险 {deliveryView.findings.length}</span>
            </button>
          )}
        </div>
        <div className="ww-editor-head__right">
          {inNamedAccount ? (
            <>
              <button
                type="button"
                className="cs-ed-quick-btn"
                aria-label="智能配图"
                data-testid="ww-goto-visual"
                onClick={() => navigate({ kind: 'visual', articleId: article.id })}
              >
                <Icon name="image" size={16} />
                <span className="cs-ed-quick-label">智能配图</span>
              </button>
              <button
                type="button"
                className="cs-ed-quick-btn cs-ed-quick-btn--primary"
                data-testid="ww-goto-layout"
                onClick={() => navigate({ kind: 'layout', articleId: article.id })}
              >
                <Icon name="layout-template" size={16} />
                <span>待审稿排版与导出</span>
              </button>
            </>
          ) : null}
          {studio ? (
            <button
              type="button"
              className={focusMode ? 'cs-ed-quick-btn cs-ed-quick-btn--focus-on' : 'cs-ed-quick-btn'}
              aria-label={focusMode ? '退出专注模式' : '专注模式'}
              data-testid="ww-focus-toggle"
              aria-pressed={focusMode}
              title={focusMode ? '退出专注创作模式，恢复完整工作台' : '进入专注创作模式，最大化编辑空间'}
              onClick={toggleFocusMode}
            >
              <Icon name={focusMode ? 'minimize-2' : 'maximize-2'} size={16} />
              <span className="cs-ed-quick-label">{focusMode ? '退出专注' : '专注模式'}</span>
            </button>
          ) : null}
          <EditorHeadActions
            onHistory={() => void prepareDocument('history')}
            view={effectiveView}
            onViewChange={changeView}
            article={article}
            onArticleChanged={doc.setArticle}
            finishEdits={doc.finishEdits}
            onDeleted={() => { doc.discardPendingSave(); navigate({ kind: 'home' }); }}
            pushing={pushing}
            pushLabel={t('action.pushDraft')}
            pushingLabel={t('action.pushing')}
            onPush={requestPush}
            onSchedule={() => setScheduleOpen(true)}
            wechatReady={wechatReady}
            onConfigureWechat={() => navigate({ kind: 'settings' })}
          />
        </div>
      </header>
      {documentError && documentError !== doc.saveError && <div className="ms-history__error" role="alert">{documentError}</div>}
      {/* 封面控件：在命名账号精修流与专注模式下默认收为页头可展开徽标，避免写作阶段被前置封面告警打断。 */}
      {((!focusMode && !inNamedAccount) || coverOpenInFocus) && (
        <CoverControl article={article} rpc={rpc} toast={toast} onArticleChanged={doc.setArticle} />
      )}

      {inNamedAccount && riskDrawerOpen && deliveryView && (
        <aside className="v3-editor-risk-drawer" aria-label="非阻断事实与风险提醒" data-testid="ww-editor-risk-drawer">
          <div className="v3-editor-risk-drawer__head">
            <strong>事实溯源与医学风险提醒（{deliveryView.findings.length} 条 · 非阻断，终审交公司专业/法务人员）</strong>
            <button type="button" className="cs-close" aria-label="收起风险提醒" onClick={() => setRiskDrawerOpen(false)}>
              <Icon name="x" size={16} />
            </button>
          </div>
          {deliveryView.findings.length > 0 ? (
            <ul className="v3-findings-list v3-findings-list--compact">
              {deliveryView.findings.map((f, idx) => {
                const cleanExcerpt = f.excerpt.replace(/[#*`>]+/g, '').trim();
                const shortText = cleanExcerpt.length > 68 ? cleanExcerpt.slice(0, 68) + '…' : cleanExcerpt;
                return (
                  <li key={idx}>
                    <strong>{f.label}</strong>：{shortText}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="v3-muted">当前未检出高风险表达；终审由公司专业与法务人员核对，不阻断编辑与待审导出。</p>
          )}
        </aside>
      )}

      <div
        className={effectiveView === 'split' ? 'ww-editor-body ww-editor-body--split' : 'ww-editor-body'}
        style={effectiveView === 'split' ? { gridTemplateColumns: splitColumns(splitRatio) } : undefined}
      >
        {effectiveView !== 'preview' ? (
          <EditorWorkbench
            pendingExternalReview={inNamedAccount}
            article={article}
            value={doc.markdown}
            onChange={doc.handleMarkdownChange}
            savedBase={doc.savedRewriteBase}
            decide={decideRewrite}
            toolbarRight={effectiveView === 'edit' ? downloadControl : undefined}
          />
        ) : null}
        {effectiveView === 'split' ? <EditorSplitter ratio={splitRatio} onRatioChange={changeSplit} /> : null}
        {effectiveView !== 'edit' ? (
          <PreviewCanvas
            html={doc.previewHtml}
            rendering={doc.previewing}
            theme={doc.theme}
            trialTheme={doc.trialTheme}
            layoutRevision={currentLayout.revision}
            defaultTheme={accountDefault}
            onTrialChange={setTrialTheme}
            onApply={next => {
              void doc.setTheme(next)?.then(() => {
                toast.push({ kind: 'success', title: '本篇已应用「' + themeName(next) + '」' });
              }).catch(() => { /* StatusStrip provides retry for this pending save. */ });
            }}
            zoom={zoom}
            onZoomChange={setZoom}
            extraActions={downloadControl}
          />
        ) : null}
      </div>

      <StatusStrip
        items={[
          <>{countWords(doc.markdown).toLocaleString('zh-Hans-CN')} 字</>,
          <button
            type="button"
            className="ww-statusstrip__gate"
            data-testid="ww-gate-chip"
            aria-expanded={gateOpen}
            aria-controls="ww-gate-overlay"
            onClick={() => onGateOpenChange(!gateOpen)}
          >
            <Icon
              name={gateStatus.blocking ? 'shield-alert' : 'shield-check'}
              size={12}
              className={gateStatus.blocking ? 'ww-statusstrip__gate-icon--warn' : 'ww-statusstrip__gate-icon--ok'}
            />
            <span className="ww-statusstrip__gate-label">门禁 {gateStatus.label}</span>
            <Icon name="chevron-up" size={12} />
          </button>,
          missingImages > 0 ? (
            <button
              type="button"
              className="ww-statusstrip__img-warn"
              data-testid="ww-status-missing-images"
              title={`缺失配图：${imageSummary?.missingRefs.join('、')}`}
              onClick={() => navigate({ kind: 'library' })}
            >
              <Icon name="triangle-alert" size={12} />
              <span>缺图 {missingImages}/{totalImages} · 去资料库</span>
            </button>
          ) : (
            <span data-testid="ww-status-images">图 {resolvedImages}/{totalImages} 张</span>
          ),
          <span data-testid="ww-status-layout">{themeName(currentLayout.theme)} · {currentLayout.fontSize}px/{currentLayout.lineHeight}</span>,
          <>模型 {model ?? '—'}</>,
        ]}
        saveState={doc.saveState}
        saveError={doc.saveError}
        onRetrySave={doc.retrySave}
        onReload={() => setDiscardConfirm(true)}
      />
      {discardConfirm && <ManuscriptConfirm title="重新加载已保存稿？" applyLabel="放弃本地修改并重新加载" busy={documentBusy}
        onCancel={() => setDiscardConfirm(false)} onApply={() => void prepareDocument('reload')}>
        当前编辑器里尚未保存的修改会被放弃，正文将恢复为服务器上的最新母稿。
      </ManuscriptConfirm>}

      <GateOverlayPanel
        open={gateOpen}
        gateLabel={gateStatus.label}
        blocking={gateStatus.blocking}
        report={gateReport}
        fixing={fixing}
        onLocate={() => changeView('edit')}
        onFixOne={() => void runFix()}
        onFixAll={() => void runFix()}
        onClose={() => onGateOpenChange(false)}
      />

      <Modal
        className="ww-workbench-dialog"
        open={gateBlockOpen}
        onClose={() => setGateBlockOpen(false)}
        title="门禁未过"
        closeLabel="关闭"
        description={`最近一次运行${gateStatus.label}。修改后再推。`}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setGateBlockOpen(false)}>取消</Button>
            <Button variant="primary" size="sm" className="ww-btn-accent" onClick={() => { setGateBlockOpen(false); void runFix(); }}>重新生成并修复</Button>
          </>
        }
      >
        <p className="ww-modal-note">推送前可在 <CodeChip>门禁报告</CodeChip> 面板查看未过规则并逐项修复。</p>
      </Modal>

      <ScheduleForm
        key={article.id}
        open={scheduleOpen}
        initial={{ name: article.title }}
        submitLabel="创建定时"
        busy={scheduleBusy}
        onCancel={() => setScheduleOpen(false)}
        onSubmit={(request) => void submitSchedule(request)}
      />
    </div>
  );
}
