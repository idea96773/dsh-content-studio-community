import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { AccountProfile } from '@/shared/accounts';
import type { DeliveryList } from '@/shared/delivery';
import type { V3CoverFraming, V3CoverType, V3ImageSlot, V3SlotId, V3VisualView } from '@/shared/v3-visuals';
import { extractVisualParagraphs, resolveSlotPlacement } from '@/shared/visual-paragraphs';
import { sourceParts } from '@/shared/visual-sources';
import { Icon } from '../../components/Icon';
import type { WewriteRpc } from '../../lib/rpc';
import { useStore } from '../../store';
import { useAccountContext } from '../account-context';
import { Card, Empty, StudioButton } from '../ui';
import { saveFile } from '../VisualArticle';
import { zipFiles } from '../VisualCards';
import {
  v3DeliveryList,
  v3VisualsExportPackage,
  v3VisualsGenerateCover,
  v3VisualsGenerateSlot,
  v3VisualsPlaceSlot,
  v3VisualsPlan,
  v3VisualsPlanCover,
  v3VisualsRead,
  v3VisualsRemoveSlotImage,
  v3VisualsUpdateCoverCrop,
  v3VisualsUpdateSlot,
  v3VisualsUploadCover,
  v3VisualsUploadSlot,
} from './api';
import './v3-visuals.css';

const ACCEPTED_MIME = /^image\/(png|jpeg|jpg|webp)$/i;
type FocusPanel = V3SlotId | 'cover' | 'handoff';

const COVER_TYPES: ReadonlyArray<{ id: V3CoverType; label: string }> = [
  { id: 'myth', label: '误区提醒型' },
  { id: 'study', label: '研究解读型' },
  { id: 'mechanism', label: '机制科普型' },
  { id: 'decision', label: '选择建议型' },
];

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const base64 = raw.includes(',') ? raw.split(',')[1] : raw;
      if (!base64) reject(new Error('图片读取结果为空'));
      else resolve(base64);
    };
    reader.onerror = () => reject(new Error('无法读取所选本地图片'));
    reader.readAsDataURL(file);
  });
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const [header, b64] = dataUrl.split(',');
  const mime = header?.match(/data:([^;]+);/i)?.[1] ?? 'image/png';
  const bytes = Uint8Array.from(atob(b64 ?? ''), (c) => c.charCodeAt(0));
  saveFile(new Blob([bytes], { type: mime }), filename);
}

function formatKb(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function SourceLinks({
  slot,
  rpc,
  view,
  onSave,
}: {
  slot: V3ImageSlot;
  rpc: WewriteRpc;
  view: V3VisualView;
  onSave: (v: V3VisualView) => void;
}) {
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [keywords, setKeywords] = useState('');
  const [papers, setPapers] = useState<{ title: string; url: string }[]>([]);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const requests = useRef<AbortController | null>(null);
  useEffect(() => {
    requests.current = new AbortController();
    return () => requests.current?.abort();
  }, []);
  const scope = {
    account_id: view.plan.account_id,
    articleId: view.article.id,
    revision: view.plan.revision,
    slotId: slot.slotId,
  };
  const findPapers = async () => {
    setWorking(true);
    setPapers([]);
    setMessage('');
    try {
      const found = await rpc.call<{ papers: typeof papers }>(
        'v3/visuals/findPapers',
        { ...scope, query: keywords.trim() },
        requests.current?.signal,
      );
      setPapers(found.papers);
      setMessage(found.papers.length ? 'Crossref 题录匹配，原文及图片授权待核对' : '未找到匹配题录，可更换英文题名或 DOI。');
    } catch {
      setMessage('本机未能取得题录，可打开 PubMed 继续检索。');
    } finally {
      setWorking(false);
    }
  };
  const attach = async (paper: (typeof papers)[number]) => {
    setWorking(true);
    try {
      const sourceHint = [slot.sourceHint, paper.title, paper.url].filter(Boolean).join('\n');
      const next = await v3VisualsUpdateSlot(rpc, { ...scope, sourceHint }, requests.current?.signal);
      if (!requests.current?.signal.aborted) onSave(next);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setWorking(false);
    }
  };
  const check = async (url: string) => {
    const show = (msg: string) => setChecks((previous) => ({ ...previous, [url]: msg }));
    show('检查中…');
    try {
      const result = await rpc.call<{ status: number; reachable: boolean }>(
        'v3/visuals/checkSource',
        { ...scope, url },
        requests.current?.signal,
      );
      show(result.reachable ? '页面可访问，图片授权待核对' : `HTTP ${result.status}，请打开核对`);
    } catch {
      show('本机未能验证，可打开核对');
    }
  };
  const query = encodeURIComponent(keywords.trim());
  return (
    <div className="p04-source-box">
      {slot.sourceHint && (
        <div className="p04-source-hint">
          来源线索（待核实）：
          {sourceParts(slot.sourceHint).map((part, i) =>
            part.href ? (
              <span key={i} className="p04-source-link-item">
                <a href={part.href} target="_blank" rel="noopener noreferrer">
                  {part.text}
                </a>{' '}
                <button
                  type="button"
                  className="p04-btn p04-btn--xs"
                  disabled={checks[part.href] === '检查中…'}
                  onClick={() => void check(part.href!)}
                >
                  检查链接
                </button>{' '}
                <span role="status">{checks[part.href]}</span>
              </span>
            ) : (
              part.text
            ),
          )}
        </div>
      )}
      <details className="p04-source-find">
        <summary>查找原始来源（Crossref / PubMed）</summary>
        <div className="p04-source-find-body">
          <div className="p04-btn-row">
            <input
              className="p04-input"
              aria-label="机构、原文题名或 DOI"
              placeholder="输入机构、原文题名或 DOI"
              value={keywords}
              maxLength={160}
              disabled={working}
              onChange={(e) => {
                setKeywords(e.target.value);
                setPapers([]);
                setMessage('');
              }}
            />
            <button
              type="button"
              className="p04-btn p04-btn--sm"
              disabled={working || keywords.trim().length < 2}
              onClick={() => void findPapers()}
            >
              检索
            </button>
          </div>
          <div className="p04-source-ext">
            <a href={`https://www.bing.com/search?q=${query}%20官方原文`} target="_blank" rel="noopener noreferrer">
              检索机构原文
            </a>
            {' · '}
            <a href={`https://pubmed.ncbi.nlm.nih.gov/?term=${query}`} target="_blank" rel="noopener noreferrer">
              在 PubMed 打开
            </a>
          </div>
          {message && <div role="status" className="p04-muted">{working ? '处理中…' : message}</div>}
          {papers.map((paper) => (
            <div key={paper.url} className="p04-paper-row">
              <a href={paper.url} target="_blank" rel="noopener noreferrer">
                {paper.title}
              </a>
              <button
                type="button"
                className="p04-btn p04-btn--xs"
                disabled={working || sourceParts(slot.sourceHint).some((p) => p.href === paper.url)}
                onClick={() => void attach(paper)}
              >
                附到此图
              </button>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

export function V3VisualsWorkspace({ articleId }: { articleId?: string }) {
  const accounts = useAccountContext();
  const { navigate } = useStore();
  const active = accounts?.directory.accounts.find(
    (a) => a.account_id === accounts.directory.current && a.status === 'active',
  );

  if (!accounts || !active) {
    return (
      <div className="v3-page" data-testid="v3-visuals-account-required">
        <header className="v3-hero v3-hero--slim">
          <h1>智能配图</h1>
          <p>请先选择工作账号，再为当前稿件策划正文插图位置与 2.35:1 公众号大封面。</p>
        </header>
        <Card title="选择工作账号">
          <Empty icon="users">配图方案、本地图片资产与大封面均按工作账号隔离保存。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'accounts' })}>
            前往账号管理
          </StudioButton>
        </Card>
      </div>
    );
  }

  return (
    <AccountVisualsWorkspace
      key={`${active.account_id}/${articleId ?? ''}`}
      account={active}
      rpc={accounts.strategyRpc}
      initialArticleId={articleId}
    />
  );
}

function AccountVisualsWorkspace({
  account,
  rpc,
  initialArticleId,
}: {
  account: AccountProfile;
  rpc: WewriteRpc;
  initialArticleId?: string;
}) {
  const accountId = account.account_id;
  const { navigate, refreshSnapshot } = useStore();

  const [articles, setArticles] = useState<DeliveryList['items'] | null>(null);
  const [selectedId, setSelectedId] = useState(initialArticleId ?? '');
  const [view, setView] = useState<V3VisualView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // V2.0 Enhanced Direction A interactive focus
  const [focus, setFocus] = useState<FocusPanel>('slot_1');
  const [relocatingSlotId, setRelocatingSlotId] = useState<V3SlotId | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ dataUrl: string; title: string } | null>(null);

  // Per-slot editable drafts synced when focus/view changes
  const [slotDraft, setSlotDraft] = useState({
    title: '',
    caption: '',
    scene: '',
    prompt: '',
    sourceHint: '',
  });
  const [referenceDraft, setReferenceDraft] = useState<{ slotId: V3SlotId; url: string; authorized: boolean }>();

  // Single 2.35:1 Big Cover drafts (V1.1 Wide Default + V1.0 1:1 Compat Optional)
  const [coverFraming, setCoverFraming] = useState<V3CoverFraming>('wide');
  const [coverHeadline, setCoverHeadline] = useState('');
  const [coverSubline, setCoverSubline] = useState('');
  const [coverType, setCoverType] = useState<V3CoverType>('myth');
  const [widePromptDraft, setWidePromptDraft] = useState('');
  const [cropX, setCropX] = useState(50);
  const [cropY, setCropY] = useState(50);

  const slotInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetSlotRef = useRef<V3SlotId>('slot_1');
  const loadAbort = useRef<AbortController | null>(null);

  const syncDrafts = useCallback((next: V3VisualView, activeFocus: FocusPanel) => {
    setCropX(next.plan.covers.cropX);
    setCropY(next.plan.covers.cropY);
    setWidePromptDraft(next.plan.covers.widePrompt);
    setCoverFraming(next.plan.covers.coverFraming ?? 'wide');
    setCoverHeadline(next.plan.covers.coverHeadline ?? next.article.title.slice(0, 14));
    setCoverSubline(next.plan.covers.coverSubline ?? '');
    setCoverType(next.plan.covers.coverType ?? 'myth');
    const slot = next.plan.slots.find((s) => s.slotId === activeFocus);
    if (slot) {
      setSlotDraft({
        title: slot.title,
        caption: slot.caption,
        scene: slot.scene,
        prompt: slot.prompt,
        sourceHint: slot.sourceHint,
      });
    }
  }, []);

  const refresh = useCallback(
    async (explicitId?: string) => {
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
          return;
        }
        if (targetId !== selectedId) setSelectedId(targetId);
        const loaded = await v3VisualsRead(rpc, accountId, targetId, controller.signal);
        if (controller.signal.aborted) return;
        setReferenceDraft(undefined);
        setRelocatingSlotId(null);
        setView(loaded);
        syncDrafts(loaded, focus);
      } catch (err) {
        if (!controller.signal.aborted) setError(errorMessage(err));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [accountId, rpc, selectedId, syncDrafts, focus],
  );

  useEffect(() => {
    void refresh(initialArticleId);
    return () => loadAbort.current?.abort();
  }, [initialArticleId]);

  // Sync slot form when switching selected slot
  useEffect(() => {
    if (!view) return;
    const slot = view.plan.slots.find((s) => s.slotId === focus);
    if (slot) {
      setSlotDraft({
        title: slot.title,
        caption: slot.caption,
        scene: slot.scene,
        prompt: slot.prompt,
        sourceHint: slot.sourceHint,
      });
    }
  }, [focus, view]);

  const applyView = useCallback(
    (next: V3VisualView, message?: string) => {
      setView(next);
      syncDrafts(next, focus);
      setError('');
      if (message) setNotice(message);
      void refreshSnapshot();
    },
    [refreshSnapshot, syncDrafts, focus],
  );

  const paragraphs = useMemo(() => {
    if (!view) return [];
    if (view.paragraphs && view.paragraphs.length > 0) return view.paragraphs;
    if (view.article.markdown) return extractVisualParagraphs(view.article.markdown);
    return [];
  }, [view]);

  const placements = useMemo(() => {
    if (!view) return {} as Record<string, { state: 'anchored' | 'needs-confirmation'; paragraphIndex: number | null; candidates: number[] }>;
    const map: Record<string, { state: 'anchored' | 'needs-confirmation'; paragraphIndex: number | null; candidates: number[] }> = {};
    for (const slot of view.plan.slots) {
      const fromHost = view.slotPlacements?.[slot.slotId];
      if (fromHost) {
        map[slot.slotId] = fromHost;
      } else {
        map[slot.slotId] = resolveSlotPlacement(paragraphs, slot);
      }
    }
    return map;
  }, [view, paragraphs]);

  const handlePlan = async () => {
    if (!view || busyAction) return;
    setBusyAction('plan');
    setError('');
    setNotice('');
    try {
      const next = await v3VisualsPlan(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
      });
      setFocus('slot_1');
      applyView(next, '已根据全文结构策划 3 处正文插图位置与大封面建议。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePlaceSlot = async (slotId: V3SlotId, paragraphIndex: number) => {
    if (!view || busyAction) return;
    setBusyAction(`place-${slotId}`);
    setError('');
    setNotice('');
    try {
      const next = await v3VisualsPlaceSlot(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId,
        paragraphIndex,
      });
      setRelocatingSlotId(null);
      setFocus(slotId);
      const order = slotId === 'slot_1' ? 1 : slotId === 'slot_2' ? 2 : 3;
      applyView(next, `图 ${order} 已定位到第 ${paragraphIndex} 段之后。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshPositions = async () => {
    if (!view || busyAction) return;
    setBusyAction('positions');
    setError('');
    try {
      const next = await rpc.call<V3VisualView>('v3/visuals/refreshPositions', {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
      });
      applyView(next, '已按最新正文同步所有插图位置。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateSlot = async (slot: V3ImageSlot) => {
    if (!view || busyAction) return;
    setBusyAction(`gen-${slot.slotId}`);
    setError('');
    setNotice('');
    try {
      const next = await v3VisualsGenerateSlot(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId: slot.slotId,
        prompt: focus === slot.slotId && slotDraft.prompt.trim() ? slotDraft.prompt.trim() : undefined,
      });
      const updatedSlot = next.plan.slots.find((s) => s.slotId === slot.slotId);
      if (updatedSlot && updatedSlot.status === 'ready' && !updatedSlot.insertedInMarkdown) {
        setRelocatingSlotId(slot.slotId);
        applyView(next, `图 ${slot.order} 已生成并安全保留，请在左侧正文选择插入段落。`);
      } else {
        applyView(next, `图 ${slot.order} 已生成并插入正文对应位置。`);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSlotDetails = async (slot: V3ImageSlot) => {
    if (!view || busyAction) return;
    setBusyAction(`save-${slot.slotId}`);
    setError('');
    try {
      const next = await v3VisualsUpdateSlot(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId: slot.slotId,
        title: slotDraft.title.trim() || slot.title,
        caption: slotDraft.caption.trim(),
        prompt: slotDraft.prompt.trim(),
        ...(slot.mode === 'real-reference' ? { sourceHint: slotDraft.sourceHint.trim() } : {}),
      });
      applyView(next, `图 ${slot.order} 的提示词与图注已保存。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSwitchMode = async (slot: V3ImageSlot, mode: V3ImageSlot['mode']) => {
    if (!view || busyAction || slot.mode === mode) return;
    if (slot.imageId) {
      setError('请先移除当前已绑定图片，再切换配图方式。');
      return;
    }
    setBusyAction(`mode-${slot.slotId}`);
    setError('');
    try {
      const next = await v3VisualsUpdateSlot(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId: slot.slotId,
        mode,
        status: 'pending',
      });
      applyView(next, mode === 'real-reference' ? `图 ${slot.order} 已切换为「真实资料图」。` : `图 ${slot.order} 已切换为「AI 科普图」。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleSkip = async (slot: V3ImageSlot) => {
    if (!view || busyAction) return;
    const nextStatus = slot.status === 'skipped' ? 'pending' : 'skipped';
    setBusyAction(`skip-${slot.slotId}`);
    setError('');
    try {
      const next = await v3VisualsUpdateSlot(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId: slot.slotId,
        status: nextStatus,
      });
      applyView(
        next,
        nextStatus === 'skipped'
          ? `图 ${slot.order} 已暂跳过（不阻断后续排版），随时可恢复。`
          : `图 ${slot.order} 已恢复为待配图状态。`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveSlotImage = async (slot: V3ImageSlot) => {
    if (!view || busyAction) return;
    setBusyAction(`rm-${slot.slotId}`);
    setError('');
    try {
      const next = await v3VisualsRemoveSlotImage(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId: slot.slotId,
        removeFromMarkdown: true,
      });
      applyView(next, `已移除图 ${slot.order} 的图片（保留插入位置，随时可重新生成或上传）。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const triggerSlotUpload = (slot: V3ImageSlot) => {
    if (
      slot.mode === 'real-reference' &&
      (referenceDraft?.slotId !== slot.slotId || !referenceDraft.authorized || !/^https?:\/\//iu.test(referenceDraft.url))
    ) {
      const suggested = sourceParts(slot.sourceHint).find((part) => part.href)?.href;
      setReferenceDraft({
        slotId: slot.slotId,
        url: referenceDraft?.slotId === slot.slotId ? referenceDraft.url : slot.reference?.url ?? suggested ?? '',
        authorized: false,
      });
      setFocus(slot.slotId);
      setError('真实资料图上传前，请先填写原始来源链接并勾选确认图片使用授权。');
      return;
    }
    uploadTargetSlotRef.current = slot.slotId;
    slotInputRef.current?.click();
  };

  const handleSlotFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !view || busyAction) return;
    if (!ACCEPTED_MIME.test(file.type)) {
      setError('仅支持上传 PNG / JPEG / WebP 格式图片。');
      return;
    }
    const slotId = uploadTargetSlotRef.current;
    const slot = view.plan.slots.find((s) => s.slotId === slotId);
    const isReference = slot?.mode === 'real-reference';
    if (isReference && (referenceDraft?.slotId !== slotId || !referenceDraft.authorized || !/^https?:\/\//iu.test(referenceDraft.url))) {
      setError('请填写原始来源链接并确认图片使用授权');
      return;
    }
    setBusyAction(`upload-${slotId}`);
    setError('');
    setNotice('');
    try {
      const base64 = await readFileAsBase64(file);
      const next = await v3VisualsUploadSlot(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        slotId,
        base64,
        mime: file.type,
        insertIntoMarkdown: true,
        ...(isReference && referenceDraft ? { reference: { url: referenceDraft.url, useAuthorized: true } } : {}),
      });
      setReferenceDraft(undefined);
      const updatedSlot = next.plan.slots.find((s) => s.slotId === slotId);
      const order = slotId === 'slot_1' ? 1 : slotId === 'slot_2' ? 2 : 3;
      if (updatedSlot && !updatedSlot.insertedInMarkdown) {
        setRelocatingSlotId(slotId);
        applyView(next, `图 ${order} 本地图片已保存，请在左侧正文选择插入段落。`);
      } else {
        applyView(next, `本地图片已绑定至图 ${order} 并插入正文对应位置。`);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePlanCover = async (explicitFraming?: V3CoverFraming) => {
    if (!view || busyAction) return;
    const targetFraming = explicitFraming ?? coverFraming;
    setBusyAction('cover-plan');
    setError('');
    setNotice('');
    try {
      const next = await v3VisualsPlanCover(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        coverFraming: targetFraming,
      });
      applyView(
        next,
        targetFraming === 'wide'
          ? '已完成 V1.1 宽幅大封面策划（未触发计费生图），确认短标题后点击下方生成。'
          : '已完成 V1.0 兼容 1:1 封面策划（未触发计费生图），确认短标题后点击下方生成。',
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateWideCover = async () => {
    if (!view || busyAction) return;
    setBusyAction('cover-wide');
    setError('');
    setNotice('');
    try {
      const next = await v3VisualsGenerateCover(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        variant: 'wide',
        coverFraming,
        coverHeadline: coverHeadline.trim(),
        coverSubline: coverSubline.trim(),
        coverType,
        prompt: widePromptDraft.trim() || undefined,
      });
      applyView(
        next,
        coverFraming === 'wide'
          ? '公众号大封面已生成，微信发布版为 900×383。'
          : '2.35:1 公众号大封面已生成并同步更新 1:1 裁切预览。',
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCoverFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !view || busyAction) return;
    if (!ACCEPTED_MIME.test(file.type)) {
      setError('仅支持上传 PNG / JPEG / WebP 格式封面图片。');
      return;
    }
    setBusyAction('upload-cover');
    setError('');
    setNotice('');
    try {
      const base64 = await readFileAsBase64(file);
      const next = await v3VisualsUploadCover(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        variant: 'wide',
        base64,
        mime: file.type,
      });
      applyView(next, '2.35:1 公众号大封面已上传并同步生成 1:1 分享裁切预览。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveCoverSettings = async (overrideFraming?: V3CoverFraming) => {
    if (!view || busyAction) return;
    const nextFraming = overrideFraming ?? coverFraming;
    setBusyAction('cover-crop');
    setError('');
    try {
      const next = await v3VisualsUpdateCoverCrop(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.plan.revision,
        shareMode: 'sync-crop',
        cropX,
        cropY,
        coverFraming: nextFraming,
        coverHeadline: coverHeadline.trim(),
        coverSubline: coverSubline.trim(),
        coverType,
        ...(overrideFraming ? {} : { widePrompt: widePromptDraft.trim() }),
      });
      applyView(next, overrideFraming ? `已切换为「${overrideFraming === 'wide' ? '宽幅大封面优先（默认）' : '兼容 1:1 裁切（备选）'}」并更新提示词。` : '大封面文案与提示词已保存。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const downloadVariant = async (imageId: string, variant: 'original' | 'wechat') => {
    if (!view) return;
    try {
      const file = await rpc.call<{filename:string; mime:string; base64:string}>('v3/visuals/downloadAsset',
        {account_id:accountId,articleId:view.article.id,imageId,variant});
      downloadDataUrl(`data:${file.mime};base64,${file.base64}`,file.filename);
    } catch (err) { setError(errorMessage(err)); }
  };
  const downloadButtons = (image: V3VisualView['previews'][string]) => <>
    <button type="button" className="p04-btn p04-btn--xs" onClick={() => void downloadVariant(image.imageId,'original')}>下载原图</button>
    <button type="button" className="p04-btn p04-btn--xs" disabled={image.wechatStatus !== 'ready'}
      onClick={() => void downloadVariant(image.imageId,'wechat')}>下载微信发布版</button>
  </>;

  const handleDownloadPackage = async () => {
    if (!view || busyAction) return;
    setBusyAction('export-pack');
    setError('');
    setNotice('');
    try {
      const pack = await v3VisualsExportPackage(rpc, {
        account_id: accountId,
        articleId: view.article.id,
      });
      const entries: Record<string, Uint8Array> = {};
      for (const f of pack.files) {
        entries[f.filename] = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
      }
      entries['配图插入说明.md'] = new TextEncoder().encode(pack.guideMarkdown);
      const safeTitle = view.article.title.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 32) || '公众号稿件';
      saveFile(zipFiles(entries), `${safeTitle}-配图包.zip`);
      setNotice(`已导出配图包（含 ${pack.files.length} 张编号图片与配图插入说明.md）。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label}已复制到剪贴板。`);
    } catch {
      setError('当前环境无法写入剪贴板，请手动选中复制。');
    }
  };

  if (loading && !view) {
    return (
      <div className="p04-page" data-testid="v3-visuals-loading">
        <div className="p04-loading">正在加载智能配图工作区…</div>
      </div>
    );
  }

  if (!articles || articles.length === 0 || !view) {
    return (
      <div className="v3-page" data-testid="v3-visuals-empty">
        <header className="v3-hero v3-hero--slim">
          <h1>智能配图</h1>
          <p>当前工作账号尚无可配图稿件，请先在新稿创作或编辑器中生成/导入母稿。</p>
        </header>
        <Card title="暂无可配图稿件">
          <Empty icon="image">完成正文写作或导入母稿后，即可在此以正文为中心可视化策划插图与 2.35:1 公众号大封面。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'compose' })}>
            前往新稿创作
          </StudioButton>
        </Card>
      </div>
    );
  }

  const { plan, article, previews } = view;
  const readySlots = plan.slots.filter((s) => s.status === 'ready');
  const widePreview = plan.covers.wideImageId ? previews[plan.covers.wideImageId] : undefined;
  const sharePreview = plan.covers.shareImageId ? previews[plan.covers.shareImageId] : undefined;
  const legacyIndependentPreview =
    plan.covers.independentImageId && plan.covers.independentImageId !== plan.covers.wideImageId
      ? previews[plan.covers.independentImageId]
      : undefined;
  const totalAssetCount = readySlots.length + (widePreview ? 1 : 0);

  // Detect any slot whose image is preserved OR needs position confirmation
  const needsConfirmSlots = plan.slots.filter((s) => {
    const p = placements[s.slotId];
    return (
      (s.status === 'ready' && !s.insertedInMarkdown) ||
      s.placementState === 'needs-confirmation' ||
      (p && p.state === 'needs-confirmation' && s.status !== 'skipped')
    );
  });

  const activeRelocSlot =
    (relocatingSlotId ? plan.slots.find((s) => s.slotId === relocatingSlotId) : undefined) ??
    needsConfirmSlots.find((s) => s.slotId === focus && s.status === 'ready' && !s.insertedInMarkdown);

  const selectedSlot = plan.slots.find((s) => s.slotId === focus);
  const selectedPlacement = selectedSlot ? placements[selectedSlot.slotId] : undefined;

  return (
    <div className="p04-page" data-testid="v3-visuals-workspace">
      <input
        ref={slotInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="p04-hidden-input"
        data-testid="v3-visuals-slot-file-input"
        onChange={(e) => void handleSlotFileChange(e)}
      />
      <input
        ref={coverInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="p04-hidden-input"
        data-testid="v3-visuals-cover-file-input"
        onChange={(e) => void handleCoverFileChange(e)}
      />

      {/* Row 1: Compact Context & Primary Workflow Bar */}
      <header className="p04-topbar">
        <div className="p04-topbar__left">
          <button
            type="button"
            className="p04-btn p04-btn--sm"
            data-testid="v3-visuals-back-editor"
            onClick={() => navigate({ kind: 'article', id: article.id })}
          >
            <Icon name="arrow-left" size={12} />
            <span>正文精修</span>
          </button>
          <select
            disabled={Boolean(busyAction)}
            aria-label="选择要配图的稿件"
            className="p04-article-select"
            data-testid="v3-visuals-article-select"
            value={article.id}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedId(nextId);
              void refresh(nextId);
            }}
          >
            {articles.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
          {view.imageProviderReady ? (
            <span className="p04-model-chip" title={`${view.activeImageProvider} · ${view.activeImageModel}`}>
              <i className="p04-dot p04-dot--ok" aria-hidden="true" />
              <span className="p04-model-chip__text">{view.activeImageProvider} · {view.activeImageModel}</span>
            </span>
          ) : (
            <button
              type="button"
              className="p04-model-chip p04-model-chip--warn"
              data-testid="v3-visuals-config-image"
              onClick={() => navigate({ kind: 'settings', section: 'images' })}
            >
              <Icon name="triangle-alert" size={12} />
              <span>未配置生图模型 · 支持本地上传</span>
            </button>
          )}
        </div>

        <div className="p04-topbar__right">
          <button
            type="button"
            className="p04-btn p04-btn--sm"
            data-testid="v3-visuals-ai-plan"
            disabled={Boolean(busyAction) || !view.textModelReady}
            title={view.textModelReady ? '沿用已验证三图策划方法，按全文重新策划 3 处正文图与大封面建议' : '请先在设置中配置默认文本模型'}
            onClick={() => void handlePlan()}
          >
            <Icon name={busyAction === 'plan' ? 'loader-circle' : 'wand-sparkles'} size={12} />
            <span>{busyAction === 'plan' ? '策划中…' : 'AI 策划配图'}</span>
          </button>
          <button
            type="button"
            className="p04-btn p04-btn--sm"
            data-testid="v3-visuals-download-pack"
            disabled={Boolean(busyAction)}
            onClick={() => void handleDownloadPackage()}
          >
            <Icon name="package" size={12} />
            <span>下载配图包</span>
          </button>
          <button
            type="button"
            className="p04-btn p04-btn--sm p04-btn--primary"
            data-testid="v3-visuals-next-layout"
            onClick={() => navigate({ kind: 'layout', articleId: article.id })}
          >
            <span>进入公众号排版</span>
            <Icon name="arrow-right" size={12} />
          </button>
        </div>
      </header>

      {/* Row 2: Single-Row Asset Index Jump Bar */}
      <nav className="p04-indexbar" aria-label="全篇配图与封面快速索引">
        <div className="p04-indexbar__pills">
          {(() => {
            const snap = plan.covers.renderedSnapshot;
            const isCoverTextDirty = Boolean(
              widePreview &&
                snap &&
                (coverHeadline.trim() !== snap.headline ||
                  coverSubline.trim() !== snap.subline ||
                  coverFraming !== snap.framing),
            );
            const coverPlannedOnly = !widePreview && Boolean(plan.covers.coverPlannedAt);
            return (
              <button
                type="button"
                className={`p04-jump ${focus === 'cover' ? 'active' : ''} ${isCoverTextDirty ? 'warn' : ''}`}
                data-testid="v3-visuals-tab-cover"
                onClick={() => {
                  setFocus('cover');
                  setRelocatingSlotId(null);
                }}
              >
                <i
                  className={`p04-dot ${isCoverTextDirty ? 'p04-dot--warn' : widePreview ? 'p04-dot--ok' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  大封面
                  {isCoverTextDirty
                    ? ' · 文案已变'
                    : widePreview
                      ? ' · 就绪'
                      : coverPlannedOnly
                        ? ' · 已策划未生图'
                        : ' · 待制作'}
                </span>
              </button>
            );
          })()}

          {plan.slots.map((slot) => {
            const pl = placements[slot.slotId];
            const isWarn =
              (slot.status === 'ready' && !slot.insertedInMarkdown) ||
              (pl?.state === 'needs-confirmation' && slot.status !== 'skipped');
            const isOk = slot.status === 'ready' && !isWarn;
            const statusText = isWarn
              ? '位置待确认'
              : isOk
                ? '已插入'
                : slot.status === 'skipped'
                  ? '已跳过'
                  : '待生成';
            return (
              <button
                key={slot.slotId}
                type="button"
                className={`p04-jump ${focus === slot.slotId ? 'active' : ''} ${isWarn ? 'warn' : ''}`}
                data-testid={`v3-visuals-tab-slot-${slot.order}`}
                onClick={() => {
                  setFocus(slot.slotId);
                  if (relocatingSlotId && relocatingSlotId !== slot.slotId) setRelocatingSlotId(null);
                  document.getElementById(`p04-inline-${slot.slotId}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                }}
              >
                <i className={`p04-dot ${isOk ? 'p04-dot--ok' : isWarn ? 'p04-dot--warn' : ''}`} aria-hidden="true" />
                <span>图 {slot.order} · {statusText}</span>
              </button>
            );
          })}

          <button
            type="button"
            className={`p04-jump ${focus === 'handoff' ? 'active' : ''}`}
            data-testid="v3-visuals-tab-handoff"
            onClick={() => {
              setFocus('handoff');
              setRelocatingSlotId(null);
            }}
          >
            <span>配图包 ({totalAssetCount})</span>
          </button>
        </div>

        <span className="p04-indexbar__meta" data-testid="v3-visuals-ready-count">
          正文图 {readySlots.length}/{plan.slots.length} · {plan.methodHash ? 'AI 策划' : '默认定位'}
        </span>
      </nav>

      {error && (
        <div className="p04-banner p04-banner--err" role="alert" data-testid="v3-visuals-error">
          <span>{error}</span>
          <button type="button" className="p04-btn p04-btn--xs" onClick={() => setError('')}>
            知道了
          </button>
        </div>
      )}
      {notice && (
        <div className="p04-banner p04-banner--ok" role="status" data-testid="v3-visuals-notice">
          <span>{notice}</span>
          <button type="button" className="p04-btn p04-btn--xs" onClick={() => setNotice('')}>
            关闭
          </button>
        </div>
      )}

      {/* Main Enhanced Direction A 2-Column Workspace */}
      <div className="p04-split">
        {/* Left Column: Article-Centric Visual Placement Flow */}
        <section className="p04-article-col" aria-label="文章正文与可视化插图位置">
          <div className="p04-article-wrap">
            <div className="p04-art-head">
              <h1 className="p04-art-h1">{article.title}</h1>
              <div className="p04-art-meta">
                <span>共 {paragraphs.length} 段 · 约 {article.charCount.toLocaleString('zh-CN')} 字</span>
                <span>·</span>
                <span>正文配图 {readySlots.length}/{plan.slots.length} 就绪</span>
                <span>·</span>
                <span>大封面 {widePreview ? '已就绪' : '待制作'}</span>
              </div>
            </div>

            {/* Non-destructive Stale / Needs-Confirmation Recovery Banner */}
            {(view.positionsStale || activeRelocSlot || needsConfirmSlots.length > 0) && (
              <div className="p04-reloc-banner" role="status" data-testid="v3-visuals-relocate-banner">
                <div className="p04-reloc-top">
                  <div>
                    <div className="p04-reloc-title">
                      <Icon name="triangle-alert" size={16} />
                      <span>
                        {activeRelocSlot
                          ? `正在为「图 ${activeRelocSlot.order} · ${activeRelocSlot.title}」选择插入段落`
                          : view.positionsStale
                            ? '正文内容已修改，请同步或确认各图插入位置（已生成图片会安全保留）'
                            : `有 ${needsConfirmSlots.length} 张配图的插入位置待确认（无需重新生图）`}
                      </span>
                    </div>
                    <p className="p04-reloc-desc">
                      {activeRelocSlot
                        ? '点击下方推荐段落，或在左侧正文任意段落之间点击「+ 插在此段之后」即可立即定位插入。'
                        : '点击任意待确认图位的推荐段落即可直接恢复，已生成或上传的图片不会丢失。'}
                    </p>
                  </div>
                  {view.positionsStale && (
                    <button
                      type="button"
                      className="p04-btn p04-btn--sm"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleRefreshPositions()}
                    >
                      一键同步位置
                    </button>
                  )}
                </div>

                {activeRelocSlot && (placements[activeRelocSlot.slotId]?.candidates.length ?? 0) > 0 && (
                  <div className="p04-reloc-cands">
                    <span>推荐段落：</span>
                    {placements[activeRelocSlot.slotId].candidates.map((idx, n) => {
                      const p = paragraphs.find((item) => item.index === idx);
                      return (
                        <button
                          key={idx}
                          type="button"
                          className="p04-cand-btn"
                          disabled={Boolean(busyAction)}
                          onClick={() => void handlePlaceSlot(activeRelocSlot.slotId, idx)}
                        >
                          第 {idx} 段后{n === 0 ? '（最匹配）' : ''}
                          {p?.heading ? ` · ${p.heading.slice(0, 12)}` : ''}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className="p04-btn p04-btn--xs"
                      onClick={() => setRelocatingSlotId(null)}
                    >
                      退出选位
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Render Unanchored Slots clearly at top if no paragraph matched yet */}
            {plan.slots
              .filter((s) => !placements[s.slotId]?.paragraphIndex)
              .map((slot) => {
                const preview = slot.imageId ? previews[slot.imageId] : undefined;
                const isSel = focus === slot.slotId;
                return (
                  <article
                    key={slot.slotId}
                    id={`p04-inline-${slot.slotId}`}
                    data-testid={`v3-visual-slot-${slot.order}`}
                    className={`p04-inline-slot warn ${isSel ? 'selected' : ''}`}
                    onClick={() => setFocus(slot.slotId)}
                  >
                    <div className="p04-slot-head">
                      <div className="p04-slot-head-left">
                        <span className="p04-slot-num warn">图 {slot.order}</span>
                        <strong className="p04-slot-name">{slot.title}</strong>
                      </div>
                      <span className="p04-slot-loc">
                        {slot.status === 'skipped' ? '已暂跳过 · 非阻断' : '位置待确认 · 点击下方选段'}
                      </span>
                    </div>
                    <div className="p04-slot-body">
                      {preview ? (
                        <div className="p04-slot-img-box">
                          <img src={preview.dataUrl} alt={slot.caption || slot.title} />
                        </div>
                      ) : (
                        <p className="p04-muted" style={{ margin: 0 }}>{slot.scene}</p>
                      )}
                      <div className="p04-btn-row">
                        <button
                          type="button"
                          className="p04-btn p04-btn--sm p04-btn--soft"
                          onClick={(e) => {
                            e.stopPropagation();
                            setFocus(slot.slotId);
                            setRelocatingSlotId(slot.slotId);
                          }}
                        >
                          在正文中选择插入位置
                        </button>
                        <button
                          type="button"
                          className="p04-btn p04-btn--sm"
                          data-testid={`v3-visual-skip-slot-${slot.order}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleSkip(slot);
                          }}
                        >
                          {slot.status === 'skipped' ? '恢复配图' : '暂不需要此图'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}

            {/* Article Paragraphs + Visual Inline Slots + Live Drop Zones */}
            {paragraphs.length === 0 ? (
              <div className="p04-empty-para">
                <p>当前稿件正文尚无可读段落，可返回正文精修补充内容，或在右侧先制作 2.35:1 公众号大封面。</p>
              </div>
            ) : (
              paragraphs.map((para) => {
                const anchoredSlots = plan.slots.filter((s) => placements[s.slotId]?.paragraphIndex === para.index);
                const isParaHighlighted = anchoredSlots.some((s) => s.slotId === focus);
                const isRecommendedDrop =
                  activeRelocSlot && placements[activeRelocSlot.slotId]?.candidates[0] === para.index;

                return (
                  <div key={para.index} className="p04-para-block">
                    {para.heading && <h2 className="p04-sec-h2">{para.heading}</h2>}
                    <p className={isParaHighlighted ? 'p04-para highlighted' : 'p04-para'}>
                      <span className="p04-para-num">P{para.index}</span>
                      {para.text}
                    </p>

                    {activeRelocSlot && (
                      <button
                        type="button"
                        className={`p04-drop-zone ${isRecommendedDrop ? 'recommended' : ''}`}
                        data-testid={`p04-place-after-${para.index}`}
                        disabled={Boolean(busyAction)}
                        onClick={() => void handlePlaceSlot(activeRelocSlot.slotId, para.index)}
                      >
                        <span>
                          <Icon name="plus" size={12} />
                          将「图 {activeRelocSlot.order} · {activeRelocSlot.title}」插在第 {para.index} 段之后
                        </span>
                        <small>{isRecommendedDrop ? '推荐位置 · 点击确认' : '点击立即插入'}</small>
                      </button>
                    )}

                    {anchoredSlots.map((slot) => {
                      const preview = slot.imageId ? previews[slot.imageId] : undefined;
                      const isSel = focus === slot.slotId;
                      const isReady = slot.status === 'ready' && Boolean(preview);
                      const isSkipped = slot.status === 'skipped';
                      return (
                        <article
                          key={slot.slotId}
                          id={`p04-inline-${slot.slotId}`}
                          data-testid={`v3-visual-slot-${slot.order}`}
                          className={`p04-inline-slot ${isSel ? 'selected' : ''} ${!isReady ? 'pending' : ''} ${isSkipped ? 'skipped' : ''}`}
                          onClick={() => setFocus(slot.slotId)}
                        >
                          <div className="p04-slot-head">
                            <div className="p04-slot-head-left">
                              <span className={`p04-slot-num ${!isReady ? 'muted' : ''}`}>图 {slot.order}</span>
                              <strong className="p04-slot-name">{slot.title}</strong>
                            </div>
                            <span className="p04-slot-loc">
                              插在第 {para.index} 段后 ·{' '}
                              {isReady
                                ? slot.insertedInMarkdown
                                  ? '已插入'
                                  : '已保留待插入'
                                : isSkipped
                                  ? '已暂跳过 · 非阻断'
                                  : slot.mode === 'real-reference'
                                    ? '真实资料图 · 待上传'
                                    : '待生成'}
                            </span>
                          </div>

                          <div className="p04-slot-body">
                            {isReady && preview ? (
                              <>
                                <div className="p04-slot-img-box">
                                  <img
                                    src={preview.dataUrl}
                                    alt={slot.caption || slot.title}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setLightboxImage({ dataUrl: preview.dataUrl, title: slot.caption || slot.title });
                                    }}
                                  />
                                </div>
                                <div className="p04-slot-cap-bar">
                                  <span>图注：{slot.caption || `图 ${slot.order} · ${slot.title}`}</span>
                                  <span
                                    className={`p04-wx-badge ${preview.wechatStatus === 'needs-action' ? 'warn' : ''}`}
                                  >
                                    {preview.wechatNote ?? `已保存 · ${formatKb(preview.originalBytes ?? preview.bytes)}`}
                                  </span>
                                </div>
                              </>
                            ) : (
                              <div className="p04-slot-placeholder">
                                <div className="p04-ph-left">
                                  <span className="p04-ph-icon" aria-hidden="true">
                                    <Icon name="image" size={16} />
                                  </span>
                                  <div className="p04-ph-text">
                                    <strong>
                                      {isSkipped
                                        ? `图 ${slot.order} · 已暂跳过（不阻断排版）`
                                        : slot.mode === 'real-reference'
                                          ? '真实资料图占位（核对出处后上传）'
                                          : 'AI 科普图占位（待生成或上传）'}
                                    </strong>
                                    <small>{slot.scene || slot.purpose || '选中后可在右侧生成或上传本地图片'}</small>
                                  </div>
                                </div>
                                <div className="p04-ph-actions">
                                  <button
                                    type="button"
                                    className={`p04-btn p04-btn--sm ${isSel ? 'p04-btn--primary' : 'p04-btn--soft'}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setFocus(slot.slotId);
                                    }}
                                  >
                                    {isSel ? '右侧制作中' : '去制作'}
                                  </button>
                                  <button
                                    type="button"
                                    className="p04-btn p04-btn--xs"
                                    data-testid={`v3-visual-skip-slot-${slot.order}`}
                                    disabled={Boolean(busyAction)}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleToggleSkip(slot);
                                    }}
                                  >
                                    {isSkipped ? '恢复' : '暂跳过'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right Column: Context-Aware Focused Inspector */}
        <aside className="p04-inspector" aria-label="当前图片制作与大封面工作区">
          {focus === 'cover' ? (
            (() => {
              const isWideMode = coverFraming === 'wide';
              const maxRecChars = isWideMode ? 14 : 12;
              const visibleHeadlineChars = coverHeadline.replace(/[｜|\s]/g, '').length;
              const snap = plan.covers.renderedSnapshot;
              const isCoverTextDirty = Boolean(
                widePreview &&
                  snap &&
                  (coverHeadline.trim() !== snap.headline ||
                    coverSubline.trim() !== snap.subline ||
                    coverFraming !== snap.framing),
              );
              const coverPlannedOnly = !widePreview && Boolean(plan.covers.coverPlannedAt);
              return (
                <>
                  <div className="p04-ins-head">
                    <h2>公众号大封面（2.35 : 1）</h2>
                    <span
                      className={`p04-wx-badge ${isCoverTextDirty ? 'warn' : widePreview ? '' : 'neutral'}`}
                    >
                      {isCoverTextDirty
                        ? '文案已变·需重生成'
                        : widePreview
                          ? '微信版就绪'
                          : coverPlannedOnly
                            ? '仅完成策划·未生图'
                            : '待制作'}
                    </span>
                  </div>
                  <div className="p04-ins-body">
                    <section className="p04-card" data-testid="v3-visuals-wide-cover">
                      <div className="p04-card-title">
                        <span>头条大封面预览（900×383）</span>
                        <span className="p04-tag">2.35 : 1</span>
                      </div>

                      {/* Framing Strategy Switcher: V1.1 Wide Default vs V1.0 1:1 Compat Optional */}
                      <div className="p04-frame-tabs" role="tablist" aria-label="封面构图策略">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isWideMode}
                          data-testid="v3-visuals-framing-wide"
                          className={isWideMode ? 'p04-frame-tab active' : 'p04-frame-tab'}
                          disabled={Boolean(busyAction)}
                          onClick={() => {
                            setCoverFraming('wide');
                            if (plan.covers.coverFraming !== 'wide') void handleSaveCoverSettings('wide');
                          }}
                        >
                          宽幅大封面优先（默认）
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={!isWideMode}
                          data-testid="v3-visuals-framing-compat"
                          className={!isWideMode ? 'p04-frame-tab active' : 'p04-frame-tab'}
                          disabled={Boolean(busyAction)}
                          onClick={() => {
                            setCoverFraming('compat-square');
                            if (plan.covers.coverFraming !== 'compat-square') void handleSaveCoverSettings('compat-square');
                          }}
                        >
                          兼容 1:1 裁切（备选）
                        </button>
                      </div>

                      <div className="p04-cover-stage">
                        {widePreview ? (
                          <img
                            src={widePreview.dataUrl}
                            alt="2.35:1 公众号大封面"
                            onClick={() => setLightboxImage({ dataUrl: widePreview.dataUrl, title: '2.35:1 公众号大封面' })}
                          />
                        ) : (
                          <div className="p04-cover-typo-preview">
                            <span className="p04-cover-type-tag">
                              {COVER_TYPES.find((t) => t.id === coverType)?.label ?? '误区提醒型'}
                              {plan.covers.wideLayoutPattern && isWideMode ? ` · ${plan.covers.wideLayoutPattern.slice(0, 8)}` : ''}
                            </span>
                            <strong>{coverHeadline || article.title.slice(0, 14)}</strong>
                            {coverSubline && <small>{coverSubline}</small>}
                            <span className="p04-cover-safe-hint">
                              {coverPlannedOnly
                                ? '已完成方法 01 策划（尚未计费生图）· 确认文案后点击下方生成'
                                : isWideMode
                                  ? '2.35:1 全画幅自由构图示意 · 不迁就 1:1 裁切'
                                  : '1:1 中央安全区文案示意 · 点击下方即可生图'}
                            </span>
                          </div>
                        )}
                      </div>

                      {isWideMode ? (
                        <div className="p04-feed-preview" data-testid="v3-visuals-mobile-feed">
                          <div className="p04-feed-thumb">
                            {widePreview ? (
                              <img src={widePreview.dataUrl} alt="手机横幅预览" />
                            ) : (
                              <div className="p04-feed-thumb-empty">2.35:1</div>
                            )}
                          </div>
                          <div className="p04-feed-meta">
                            <div className="p04-feed-meta-top">
                              <strong>手机横幅预览</strong>
                              <span className="p04-tag">头条视角</span>
                            </div>
                            <span className="p04-feed-title">{article.title}</span>
                            <small>默认专注单篇头条大封面整体感，不压缩在 1:1 框内</small>
                          </div>
                        </div>
                      ) : (
                        <div className="p04-crop-row" data-testid="v3-visuals-square-cover">
                          <div className="p04-crop-thumb">
                            {sharePreview || widePreview ? (
                              <img
                                src={(cropX === plan.covers.cropX ? sharePreview ?? widePreview : widePreview)!.dataUrl}
                                alt="1:1 转发方图自动裁切预览"
                                style={{ objectPosition: `${cropX}% ${cropY}%` }}
                              />
                            ) : (
                              <div className="p04-crop-empty">1 : 1</div>
                            )}
                          </div>
                          <div className="p04-crop-ctrl">
                            <div className="p04-card-title p04-crop-title">
                              <span>1:1 自动裁切</span>
                              <span className="p04-tag">1 : 1 · 焦点 {cropX}%</span>
                            </div>
                            <small>备选兼容转发方图，由中央安全区自动裁出</small>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              value={cropX}
                              className="p04-range"
                              aria-label="调整 1:1 裁切横向焦点"
                              onChange={(e) => setCropX(Number(e.target.value))}
                            />
                          </div>
                        </div>
                      )}
                    </section>

                    <section className="p04-card">
                      <div className="p04-card-title">
                        <span>封面文案与创意方向</span>
                        <button
                          type="button"
                          className="p04-btn p04-btn--xs p04-btn--soft"
                          data-testid="v3-visuals-plan-cover"
                          disabled={Boolean(busyAction) || !view.textModelReady}
                          onClick={() => void handlePlanCover()}
                        >
                          <Icon name={busyAction === 'cover-plan' ? 'loader-circle' : 'wand-sparkles'} size={12} />
                          <span>{busyAction === 'cover-plan' ? '策划中…' : 'AI 策划封面'}</span>
                        </button>
                      </div>
                      <label className="p04-field">
                        <span>
                          <span>封面主标题（{isWideMode ? '6–14' : '6–12'} 字，可用 ｜ 断行）</span>
                          <small className={visibleHeadlineChars > maxRecChars ? 'p04-warn-text' : ''}>
                            {visibleHeadlineChars} 字{visibleHeadlineChars > maxRecChars ? ' · 偏长' : ''}
                          </small>
                        </span>
                        <input
                          className="p04-input"
                          maxLength={40}
                          value={coverHeadline}
                          onChange={(e) => setCoverHeadline(e.target.value)}
                          placeholder={isWideMode ? '输入 6–14 字编辑观点主标题' : '输入 6–12 字居中安全区短标题'}
                        />
                      </label>
                      {isCoverTextDirty && snap && (
                        <div className="p04-dirty-alert" role="status" data-testid="v3-visuals-cover-dirty">
                          <strong>文案或构图已修改：</strong>当前展示仍为旧图（原主标「{snap.headline}」），新文案尚未写入图片，请点击下方重新生成。
                        </div>
                      )}
                      <label className="p04-field">
                        <span>辅助短句（可选，留空则不显示）</span>
                        <input
                          className="p04-input"
                          maxLength={40}
                          value={coverSubline}
                          onChange={(e) => setCoverSubline(e.target.value)}
                          placeholder="主标题已足够明确时可留空"
                        />
                      </label>
                      <div className="p04-field">
                        <span>封面创意方向（类型决定创意，非固定配色模板）</span>
                        <div className="p04-type-pills">
                          {COVER_TYPES.map((t) => (
                            <button
                              key={t.id}
                              type="button"
                              className={coverType === t.id ? 'p04-type-pill active' : 'p04-type-pill'}
                              onClick={() => setCoverType(t.id)}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="p04-btn-row">
                        <button
                          type="button"
                          className="p04-btn p04-btn--primary"
                          data-testid="v3-visuals-generate-wide"
                          disabled={Boolean(busyAction) || !view.imageProviderReady}
                          onClick={() => void handleGenerateWideCover()}
                        >
                          <Icon name={busyAction === 'cover-wide' ? 'loader-circle' : 'wand-sparkles'} size={12} />
                          <span>
                            {busyAction === 'cover-wide'
                              ? '生成中…'
                              : widePreview
                                ? isCoverTextDirty
                                  ? '按新文案重新生成'
                                  : '重新生成大封面'
                                : '生成 2.35:1 大封面'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="p04-btn p04-btn--sm"
                          data-testid="v3-visuals-upload-wide"
                          disabled={Boolean(busyAction)}
                          onClick={() => coverInputRef.current?.click()}
                        >
                          上传封面
                        </button>
                        {widePreview && downloadButtons(widePreview)}
                      </div>
                      {(cropX !== plan.covers.cropX ||
                        coverHeadline !== (plan.covers.coverHeadline ?? '') ||
                        coverSubline !== (plan.covers.coverSubline ?? '') ||
                        coverType !== (plan.covers.coverType ?? 'myth')) && (
                        <button
                          type="button"
                          className="p04-btn p04-btn--sm p04-btn--soft"
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleSaveCoverSettings()}
                        >
                          保存文案与构图设置
                        </button>
                      )}
                    </section>

                    <details className="p04-fold">
                      <summary>
                        <span>高级策划方案、执行提示词与资产详情</span>
                        <small>按需展开</small>
                      </summary>
                      <div className="p04-fold-body">
                        {(plan.covers.articlePromise || plan.covers.visualConcept || plan.covers.wideLayoutPattern) && (
                          <div className="p04-meta-kv">
                            {plan.covers.wideLayoutPattern && <span>宽幅范式：{plan.covers.wideLayoutPattern}</span>}
                            {plan.covers.articlePromise && <span>核心承诺：{plan.covers.articlePromise}</span>}
                            {plan.covers.visualConcept && <span>视觉创意：{plan.covers.visualConcept}</span>}
                            {plan.covers.colorMaterial && <span>配色材质：{plan.covers.colorMaterial}</span>}
                            {plan.covers.factualConstraints && <span>事实边界：{plan.covers.factualConstraints}</span>}
                          </div>
                        )}
                        <label className="p04-field">
                          <span>
                            {isWideMode ? '方法 02｜V1.1 默认宽幅生图提示词' : '方法 02｜V1.0 兼容 1:1 备选提示词'}
                          </span>
                          <textarea
                            className="p04-textarea"
                            rows={5}
                            value={widePromptDraft}
                            onChange={(e) => setWidePromptDraft(e.target.value)}
                          />
                        </label>
                        <div className="p04-btn-row">
                          <button
                            type="button"
                            className="p04-btn p04-btn--sm"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleSaveCoverSettings()}
                          >
                            保存提示词
                          </button>
                          <button
                            type="button"
                            className="p04-btn p04-btn--sm"
                            onClick={() => void handleCopyText(widePromptDraft, '大封面执行提示词')}
                          >
                            复制完整提示词
                          </button>
                        </div>
                        {widePreview && (
                          <div className="p04-meta-kv">
                            <span>文件名：{widePreview.filename}</span>
                            <span>原图：{widePreview.sourceWidth && `${widePreview.sourceWidth}×${widePreview.sourceHeight} · `}{formatKb(widePreview.originalBytes ?? widePreview.bytes)}</span>
                            <span>微信适配：{widePreview.wechatNote}</span>
                          </div>
                        )}
                        {legacyIndependentPreview && (
                          <div className="p04-legacy-note">
                            <span>历史独立 1:1 方图资产已保留（不删除旧数据）。</span>
                            <button
                              type="button"
                              className="p04-btn p04-btn--xs"
                              onClick={() => downloadDataUrl(legacyIndependentPreview.dataUrl, '00-历史独立方图.png')}
                            >
                              下载历史方图
                            </button>
                          </div>
                        )}
                      </div>
                    </details>
                  </div>
                </>
              );
            })()
          ) : focus === 'handoff' ? (
            <>
              <div className="p04-ins-head">
                <h2>配图资产与人工接管</h2>
                <span className={`p04-wx-badge ${readySlots.length === plan.slots.length && widePreview ? '' : 'warn'}`}>
                  {totalAssetCount}/{plan.slots.length + 1} 已备妥
                </span>
              </div>
              <div className="p04-ins-body">
                <section className="p04-card">
                  <div className="p04-card-title">
                    <span>编号配图包清单（ZIP）</span>
                    <small>可直接人工上传微信后台</small>
                  </div>

                  <div className={`p04-pack-item ${widePreview ? '' : 'missing'}`}>
                    <div>
                      <div className="p04-pack-name">{widePreview?.filename ?? '00-公众号封面.jpg'}</div>
                      <div className="p04-pack-sub">
                        {widePreview ? widePreview.wechatNote : '待制作 2.35:1 大封面'}
                      </div>
                    </div>
                    {widePreview ? (
                        downloadButtons(widePreview)
                    ) : (
                      <button type="button" className="p04-btn p04-btn--xs p04-btn--soft" onClick={() => setFocus('cover')}>
                        去制作
                      </button>
                    )}
                  </div>

                  {plan.slots.map((slot) => {
                    const prev = slot.imageId ? previews[slot.imageId] : undefined;
                    const pl = placements[slot.slotId];
                    return (
                      <div key={slot.slotId} className={`p04-pack-item ${prev ? '' : 'missing'}`}>
                        <div>
                          <div className="p04-pack-name">
                            {prev?.filename ?? `0${slot.order}-${slot.title.slice(0, 14)}.png`}
                          </div>
                          <div className="p04-pack-sub">
                            {prev
                              ? `${pl?.paragraphIndex ? `第 ${pl.paragraphIndex} 段后` : '位置待确认'} · ${prev.wechatNote}`
                              : slot.status === 'skipped'
                                ? '已主动跳过 · 写入缺图说明'
                                : '待补图 · 写入缺图说明'}
                          </div>
                        </div>
                        {prev ? (
                        downloadButtons(prev)
                        ) : (
                          <button
                            type="button"
                            className="p04-btn p04-btn--xs p04-btn--soft"
                            onClick={() => setFocus(slot.slotId)}
                          >
                            去补图
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <div className="p04-pack-item">
                    <div>
                      <div className="p04-pack-name">配图插入说明.md</div>
                      <div className="p04-pack-sub">含每张图的对应段落、图注、缺图说明与来源记录</div>
                    </div>
                    <span className="p04-tag">随包生成</span>
                  </div>

                  <button
                    type="button"
                    className="p04-btn p04-btn--primary"
                    disabled={Boolean(busyAction)}
                    onClick={() => void handleDownloadPackage()}
                  >
                    <Icon name="package" size={16} />
                    <span>{busyAction === 'export-pack' ? '正在打包…' : '一键下载配图包（ZIP）'}</span>
                  </button>
                </section>

                <section className="p04-card">
                  <div className="p04-card-title">
                    <span>下一步：P05 排版与人工兜底</span>
                  </div>
                  <div className="p04-check-list">
                    <div className="p04-check-row">
                      <i className={`p04-dot ${widePreview ? 'p04-dot--ok' : 'p04-dot--warn'}`} aria-hidden="true" />
                      <span>{widePreview ? '2.35:1 公众号大封面已就绪' : '尚未制作大封面（不阻断进入 P05 预览排版）'}</span>
                    </div>
                    <div className="p04-check-row">
                      <i
                        className={`p04-dot ${readySlots.length === plan.slots.length ? 'p04-dot--ok' : 'p04-dot--warn'}`}
                        aria-hidden="true"
                      />
                      <span>
                        {readySlots.length === plan.slots.length
                          ? '全部正文图已就绪，可自动带入公众号排版'
                          : `当前已就绪 ${readySlots.length}/${plan.slots.length} 张正文图，允许缺图继续排版`}
                      </span>
                    </div>
                    <div className="p04-check-row">
                      <i className="p04-dot p04-dot--ok" aria-hidden="true" />
                      <span>若微信草稿箱推送失败，可在 P05 复制排版正文或导出 HTML，搭配上方配图包人工上传</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="p04-btn p04-btn--soft"
                    onClick={() => navigate({ kind: 'layout', articleId: article.id })}
                  >
                    前往 P05 公众号排版与交付 →
                  </button>
                </section>
              </div>
            </>
          ) : selectedSlot ? (
            (() => {
              const preview = selectedSlot.imageId ? previews[selectedSlot.imageId] : undefined;
              const isReady = selectedSlot.status === 'ready' && Boolean(preview);
              const isPreservedUninserted = isReady && !selectedSlot.insertedInMarkdown;
              const isNeedsPos =
                isPreservedUninserted ||
                (selectedPlacement?.state === 'needs-confirmation' && selectedSlot.status !== 'skipped');
              const isRelocating = relocatingSlotId === selectedSlot.slotId;
              const recommendedPara = selectedPlacement?.candidates[0];

              return (
                <>
                  <div className="p04-ins-head">
                    <h2>图 {selectedSlot.order} 制作面板</h2>
                    <span className={`p04-wx-badge ${isNeedsPos ? 'warn' : isReady ? '' : 'neutral'}`}>
                      {isPreservedUninserted
                        ? '已生成·位置待确认'
                        : isReady
                          ? '已插入正文'
                          : selectedSlot.status === 'skipped'
                            ? '已跳过'
                            : '待制作'}
                    </span>
                  </div>
                  <div className="p04-ins-body">
                    {isPreservedUninserted && preview && (
                      <section className="p04-card p04-card--warn">
                        <div className="p04-card-title">
                          <span>已安全保留生成的图片</span>
                          <small>无需重扣生图额度</small>
                        </div>
                        <div className="p04-slot-img-box">
                          <img src={preview.dataUrl} alt={selectedSlot.title} />
                        </div>
                        <div className="p04-btn-row">
                          {recommendedPara && (
                            <button
                              type="button"
                              className="p04-btn p04-btn--primary"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handlePlaceSlot(selectedSlot.slotId, recommendedPara)}
                            >
                              确认推荐位置（第 {recommendedPara} 段后）
                            </button>
                          )}
                          <button
                            type="button"
                            className="p04-btn p04-btn--sm"
                            onClick={() => setRelocatingSlotId(selectedSlot.slotId)}
                          >
                            手动选段
                          </button>
                        </div>
                      </section>
                    )}

                    <section className="p04-card">
                      <div className="p04-card-title">
                        <span>配图方式</span>
                        <small>{selectedSlot.mode === 'real-reference' ? '需核对出处授权' : '支持 AI 或上传'}</small>
                      </div>
                      <div className="p04-modes">
                        <button
                          type="button"
                          className={
                            selectedSlot.status !== 'skipped' && selectedSlot.mode === 'ai-infographic'
                              ? 'p04-mode-btn active'
                              : 'p04-mode-btn'
                          }
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleSwitchMode(selectedSlot, 'ai-infographic')}
                        >
                          AI 科普图
                        </button>
                        <button
                          type="button"
                          className={
                            selectedSlot.status !== 'skipped' && selectedSlot.mode === 'real-reference'
                              ? 'p04-mode-btn active'
                              : 'p04-mode-btn'
                          }
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleSwitchMode(selectedSlot, 'real-reference')}
                        >
                          真实资料图
                        </button>
                        <button
                          type="button"
                          className="p04-mode-btn"
                          disabled={Boolean(busyAction)}
                          onClick={() => triggerSlotUpload(selectedSlot)}
                        >
                          本地上传
                        </button>
                        <button
                          type="button"
                          className="p04-mode-btn"
                          onClick={() => navigate({ kind: 'library' })}
                          title="前往素材库查看本地配套图片"
                        >
                          素材库图片
                        </button>
                        <button
                          type="button"
                          className={selectedSlot.status === 'skipped' ? 'p04-mode-btn active' : 'p04-mode-btn'}
                          disabled={Boolean(busyAction)}
                          onClick={() => void handleToggleSkip(selectedSlot)}
                        >
                          暂不配图
                        </button>
                      </div>
                    </section>

                    <section className="p04-card">
                      <div className="p04-card-title">
                        <span>插入位置</span>
                        <button
                          type="button"
                          className={`p04-btn p04-btn--xs ${isRelocating ? 'p04-btn--warn' : ''}`}
                          data-testid={`p04-relocate-btn-${selectedSlot.order}`}
                          disabled={Boolean(busyAction) || paragraphs.length === 0}
                          onClick={() => setRelocatingSlotId(isRelocating ? null : selectedSlot.slotId)}
                        >
                          {isRelocating ? '正在左侧选段…' : '调整位置'}
                        </button>
                      </div>
                      <div className={`p04-loc-box ${isNeedsPos ? 'warn' : ''}`}>
                        <span>
                          {selectedPlacement?.paragraphIndex
                            ? `插在第 ${selectedPlacement.paragraphIndex} 段之后`
                            : '原位置已变动 · 点击「调整位置」在左侧选段'}
                        </span>
                      </div>

                      <div className="p04-field">
                        <span>画面内容摘要</span>
                        <div className="p04-scene-text">{selectedSlot.scene || selectedSlot.purpose || '围绕当前段落主题制作清晰信息图'}</div>
                      </div>

                      {selectedSlot.mode === 'real-reference' && (
                        <>
                          <SourceLinks
                            key={`${article.id}/${selectedSlot.slotId}/${plan.revision}`}
                            slot={selectedSlot}
                            rpc={rpc}
                            view={view}
                            onSave={applyView}
                          />
                          {selectedSlot.reference && (
                            <div className="p04-ref-ok">
                              已核对来源授权：{selectedSlot.reference.url}
                            </div>
                          )}
                          {referenceDraft?.slotId === selectedSlot.slotId && (
                            <div className="p04-ref-form">
                              <label className="p04-field">
                                <span>原始来源链接</span>
                                <input
                                  className="p04-input"
                                  type="url"
                                  placeholder="https://..."
                                  value={referenceDraft.url}
                                  onChange={(e) => setReferenceDraft({ ...referenceDraft, url: e.target.value })}
                                />
                              </label>
                              <label className="p04-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={referenceDraft.authorized}
                                  onChange={(e) => setReferenceDraft({ ...referenceDraft, authorized: e.target.checked })}
                                />
                                <span>我已核对来源页面与本稿图片使用授权</span>
                              </label>
                            </div>
                          )}
                        </>
                      )}

                      <div className="p04-btn-row">
                        {selectedSlot.mode === 'ai-infographic' && (
                          <button
                            type="button"
                            className={isPreservedUninserted ? 'p04-btn p04-btn--sm' : 'p04-btn p04-btn--primary'}
                            data-testid={`v3-visual-generate-slot-${selectedSlot.order}`}
                            disabled={
                              Boolean(busyAction) ||
                              selectedSlot.status === 'skipped' ||
                              Boolean(view.positionsStale) ||
                              !view.imageProviderReady
                            }
                            onClick={() => void handleGenerateSlot(selectedSlot)}
                          >
                            <Icon name={busyAction === `gen-${selectedSlot.slotId}` ? 'loader-circle' : 'wand-sparkles'} size={12} />
                            <span>
                              {busyAction === `gen-${selectedSlot.slotId}`
                                ? '生成中…'
                                : isPreservedUninserted
                                  ? '重新生成'
                                  : isReady
                                    ? '重新生成（保留位置）'
                                    : `生成图 ${selectedSlot.order}`}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={selectedSlot.mode === 'real-reference' ? 'p04-btn p04-btn--primary' : 'p04-btn p04-btn--sm'}
                          data-testid={`v3-visual-upload-slot-${selectedSlot.order}`}
                          disabled={Boolean(busyAction) || Boolean(view.positionsStale)}
                          onClick={() => triggerSlotUpload(selectedSlot)}
                        >
                          <Icon name="image-plus" size={12} />
                          <span>{isReady ? '上传替换' : '本地上传'}</span>
                        </button>
                      </div>
                    </section>

                    {isReady && preview && (
                      <section className="p04-asset-box">
                        <div className="p04-status-line">
                          <span>原图已保存</span>
                          <span>{formatKb(preview.bytes)}</span>
                        </div>
                        <div className="p04-status-line">
                          <span>微信发布适配</span>
                          <span className={preview.wechatStatus === 'needs-action' ? 'p04-status-warn' : 'p04-status-ok'}>
                            {preview.wechatNote ?? '已就绪'}
                          </span>
                        </div>
                        <div className="p04-btn-row" style={{ marginTop: 4 }}>
                          {downloadButtons(preview)}
                          <button
                            type="button"
                            className="p04-btn p04-btn--xs"
                            onClick={() =>
                              void handleCopyText(
                                `${preview.filename ?? `图 ${selectedSlot.order}`}：插在第 ${selectedPlacement?.paragraphIndex ?? '?'} 段后，图注「${selectedSlot.caption || selectedSlot.title}」`,
                                '插图位置说明',
                              )
                            }
                          >
                            复制位置说明
                          </button>
                          <button
                            type="button"
                            className="p04-btn p04-btn--xs"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleRemoveSlotImage(selectedSlot)}
                          >
                            移除图片
                          </button>
                        </div>
                      </section>
                    )}

                    <details className="p04-fold">
                      <summary>
                        <span>完整提示词、图注与资产详情</span>
                        <small>按需展开</small>
                      </summary>
                      <div className="p04-fold-body">
                        <label className="p04-field">
                          <span>图片名称</span>
                          <input
                            className="p04-input"
                            value={slotDraft.title}
                            onChange={(e) => setSlotDraft((d) => ({ ...d, title: e.target.value }))}
                          />
                        </label>
                        <label className="p04-field">
                          <span>正文图注</span>
                          <input
                            className="p04-input"
                            value={slotDraft.caption}
                            onChange={(e) => setSlotDraft((d) => ({ ...d, caption: e.target.value }))}
                          />
                        </label>
                        <label className="p04-field">
                          <span>文生图提示词</span>
                          <textarea
                            className="p04-textarea"
                            rows={3}
                            value={slotDraft.prompt}
                            onChange={(e) => setSlotDraft((d) => ({ ...d, prompt: e.target.value }))}
                          />
                        </label>
                        {selectedSlot.mode === 'real-reference' && (
                          <label className="p04-field">
                            <span>来源线索或原文链接</span>
                            <textarea
                              className="p04-textarea"
                              rows={2}
                              value={slotDraft.sourceHint}
                              onChange={(e) => setSlotDraft((d) => ({ ...d, sourceHint: e.target.value }))}
                            />
                          </label>
                        )}
                        <div className="p04-btn-row">
                          <button
                            type="button"
                            className="p04-btn p04-btn--sm p04-btn--soft"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleSaveSlotDetails(selectedSlot)}
                          >
                            保存修改
                          </button>
                          <button
                            type="button"
                            className="p04-btn p04-btn--sm"
                            onClick={() => void handleCopyText(slotDraft.prompt || selectedSlot.scene, `图 ${selectedSlot.order} 提示词`)}
                          >
                            复制提示词
                          </button>
                        </div>
                        {preview && (
                          <div className="p04-meta-kv">
                            <span>资产文件：{preview.filename}</span>
                            <span>模型来源：{preview.provider} · {preview.model}</span>
                          </div>
                        )}
                      </div>
                    </details>
                  </div>
                </>
              );
            })()
          ) : null}
        </aside>
      </div>

      {/* Clean Original Image Lightbox */}
      {lightboxImage && (
        <div
          className="p04-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.title}
          onClick={() => setLightboxImage(null)}
        >
          <div className="p04-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <div className="p04-lightbox-head">
              <strong>{lightboxImage.title}</strong>
              <button type="button" className="p04-btn p04-btn--xs" onClick={() => setLightboxImage(null)}>
                关闭
              </button>
            </div>
            <img src={lightboxImage.dataUrl} alt={lightboxImage.title} />
          </div>
        </div>
      )}
    </div>
  );
}
