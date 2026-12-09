import type { AppliedLayout } from '@/shared/article-layout';
import type { DeliveryView, ReviewState } from '@/shared/delivery';
import { visualThemes } from './VisualArticle';

const REVIEW_TEXT: Record<ReviewState, { label: string; tone: 'ok' | 'warn' | 'err' | 'neutral' }> = {
  pending: { label: '待人工审核', tone: 'warn' },
  approved: { label: '已签核母稿', tone: 'ok' },
  changes: { label: '退回需修改', tone: 'warn' },
  judgment: { label: '待人工判断', tone: 'warn' },
  stale: { label: '改稿后需重签', tone: 'warn' },
  blocked: { label: '来源撤权阻断', tone: 'err' },
};

function layoutThemeTitle(id: string) {
  return visualThemes.find((t) => t.id === id)?.name ?? id;
}

export function DeliveryStatusBar({
  view,
  appliedLayout,
  isTrial = false,
  localActionNote,
}: {
  view: DeliveryView;
  appliedLayout?: AppliedLayout;
  isTrial?: boolean;
  localActionNote?: string;
}) {
  const summary = view.statusSummary;
  const versionNumber = summary?.versionNumber ?? 1;
  const reviewState = summary?.reviewState ?? view.reviewState;
  const reviewMeta = REVIEW_TEXT[reviewState];
  const layout = appliedLayout ?? view.layout;
  const layoutRevision = layout?.revision ?? summary?.layoutRevision ?? 0;
  const hasAppliedLayout = layoutRevision > 0 || Boolean(summary?.appliedLayout);

  const matchingOutputs = (view.outputs ?? []).filter(
    (out) => out.sourceVersion === view.sourceVersion && out.layoutRevision === layoutRevision,
  );
  const localOutputCurrent = Boolean(summary?.localOutputCurrent) || matchingOutputs.length > 0;
  const hasAnyOutput = (view.outputs ?? []).length > 0;
  const outputFormats = [...new Set(matchingOutputs.map((o) => (o.format === 'html' ? 'HTML' : '剪贴板')))];

  const platformReceipt = summary?.platformReceipt ?? 'unverified';
  const receiptMeta =
    platformReceipt === 'draft-received'
      ? { label: '草稿箱已收稿', note: '已匹配版本，真机显示与群发另需核对', tone: 'ok' as const }
      : platformReceipt === 'historical'
        ? { label: '仅历史草稿', note: '存在旧版本 mediaId，未匹配当前版本', tone: 'warn' as const }
        : { label: '未核验', note: '剪贴板/导出不等于公众号后台已接收', tone: 'neutral' as const };

  return (
    <section className="vs-six-states" data-testid="delivery-six-states" aria-label="六类交付状态总览">
      <div className="vs-six-state" data-state="local-proof">
        <span className="vs-six-state__step">1. 本地校样</span>
        <strong className="vs-six-state__badge vs-six-state__badge--neutral">可读 · v{versionNumber}</strong>
        <small>指纹 {view.sourceVersion.slice(0, 8)}（编辑态本地校样）</small>
      </div>

      <div className="vs-six-state" data-state="review">
        <span className="vs-six-state__step">2. 人工签核</span>
        <strong className={`vs-six-state__badge vs-six-state__badge--${reviewMeta.tone}`}>{reviewMeta.label}</strong>
        <small>
          {summary?.requiresMedicalEvidence
            ? `医学依据已核 ${summary.verifiedEvidenceCount} 条`
            : view.approved
              ? '当前版本已签核放行'
              : '签核通过后方可正式排版导出'}
        </small>
      </div>

      <div className="vs-six-state" data-state="trial">
        <span className="vs-six-state__step">3. 排版试看</span>
        <strong className={`vs-six-state__badge vs-six-state__badge--${isTrial ? 'warn' : 'ok'}`}>
          {isTrial ? '试看中 · 未应用' : '已同步'}
        </strong>
        <small>{isTrial ? '当前参数仅临时预览，尚未写入文章' : '预览与当前正式排版参数一致'}</small>
      </div>

      <div className="vs-six-state" data-state="applied-layout">
        <span className="vs-six-state__step">4. 正式排版</span>
        <strong className={`vs-six-state__badge vs-six-state__badge--${hasAppliedLayout ? 'ok' : 'warn'}`}>
          {hasAppliedLayout ? `已应用 · r${layoutRevision}` : '未正式应用 · r0'}
        </strong>
        <small>
          {layout
            ? `${layoutThemeTitle(layout.theme)} · ${layout.fontSize}px / ${layout.lineHeight}×`
            : '请先在公众号排版应用正式方案'}
        </small>
      </div>

      <div className="vs-six-state" data-state="local-output">
        <span className="vs-six-state__step">5. 本地产物</span>
        <strong className={`vs-six-state__badge vs-six-state__badge--${localOutputCurrent ? 'ok' : hasAnyOutput ? 'warn' : 'neutral'}`}>
          {localOutputCurrent
            ? `当前版已导出${outputFormats.length ? `（${outputFormats.join('/')}）` : ''}`
            : hasAnyOutput
              ? '旧产物已过期'
              : '尚未导出'}
        </strong>
        <small>{localActionNote || '仅表示宿主已生成本机 HTML/剪贴板产物'}</small>
      </div>

      <div className="vs-six-state" data-state="platform-receipt">
        <span className="vs-six-state__step">6. 公众号接收</span>
        <strong className={`vs-six-state__badge vs-six-state__badge--${receiptMeta.tone}`}>{receiptMeta.label}</strong>
        <small>{receiptMeta.note}</small>
      </div>
    </section>
  );
}
