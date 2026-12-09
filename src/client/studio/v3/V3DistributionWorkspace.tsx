import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountProfile } from '@/shared/accounts';
import type { DeliveryList } from '@/shared/delivery';
import {
  V3_DIST_PLATFORM_META,
  V3_DIST_PLATFORMS,
  type V3ChannelStatus,
  type V3DistPlatform,
  type V3DistributionView,
} from '@/shared/v3-distribution';
import { Icon } from '../../components/Icon';
import type { WewriteRpc } from '../../lib/rpc';
import { useStore } from '../../store';
import { useAccountContext } from '../account-context';
import { Card, Empty, StudioButton } from '../ui';
import { saveFile } from '../VisualArticle';
import {
  v3DeliveryList,
  v3DistributionAdapt,
  v3DistributionClear,
  v3DistributionMarkExported,
  v3DistributionRead,
  v3DistributionSave,
} from './api';
import './v3-distribution.css';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseTagsInput(raw: string): string[] {
  return raw
    .split(/[\s,，、#]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
}

function formatChannelCopyText(
  platform: V3DistPlatform,
  title: string,
  body: string,
  tags: string[],
  originalLink: string,
): string {
  const parts = [title.trim(), '', body.trim()];
  if (tags.length) {
    parts.push('', tags.map((t) => `#${t}`).join(' '));
  }
  if (platform !== 'xhs' && originalLink.trim()) {
    parts.push('', `原文链接（公众号）：${originalLink.trim()}`);
  }
  return parts.join('\n').trim() + '\n';
}

function formatPreviewText(raw: string): string {
  return raw
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function statusLabel(status: V3ChannelStatus, exportedAt?: string): string {
  if (status === 'empty') return '未生成';
  if (status === 'stale') return '母稿已更新';
  return exportedAt ? '已导出' : '已就绪';
}

export function V3DistributionWorkspace({ articleId }: { articleId?: string }) {
  const accounts = useAccountContext();
  const { navigate } = useStore();
  const active = accounts?.directory.accounts.find(
    (a) => a.account_id === accounts.directory.current && a.status === 'active',
  );

  if (!accounts || !active) {
    return (
      <div className="v3-page" data-testid="v3-dist-account-required">
        <header className="v3-hero v3-hero--slim">
          <h1>多渠道分发工作台</h1>
          <p>请先选择工作账号，再将公众号母稿一键改写为小红书、知乎与今日头条版本。</p>
        </header>
        <Card title="选择工作账号">
          <Empty icon="users">多渠道改稿版本与导出留痕均按工作账号隔离存储。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'accounts' })}>
            前往账号管理
          </StudioButton>
        </Card>
      </div>
    );
  }

  return (
    <AccountDistributionWorkspace
      key={`${active.account_id}/${articleId ?? ''}`}
      account={active}
      rpc={accounts.strategyRpc}
      initialArticleId={articleId}
    />
  );
}

function AccountDistributionWorkspace({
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

  const [articles, setArticles] = useState<DeliveryList['items'] | null>(null);
  const [selectedId, setSelectedId] = useState(initialArticleId ?? '');
  const [view, setView] = useState<V3DistributionView | null>(null);
  const [platform, setPlatform] = useState<V3DistPlatform>('xhs');
  const [extraInstruction, setExtraInstruction] = useState('');

  const [titleDraft, setTitleDraft] = useState('');
  const [coverHookDraft, setCoverHookDraft] = useState('');
  const [bodyDraft, setBodyDraft] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [originalLinkDraft, setOriginalLinkDraft] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadAbort = useRef<AbortController | null>(null);

  const syncFormForPlatform = useCallback((nextView: V3DistributionView, nextPlatform: V3DistPlatform) => {
    const draft = nextView.record.drafts[nextPlatform];
    setTitleDraft(draft?.title ?? '');
    setCoverHookDraft(draft?.coverHook ?? '');
    setBodyDraft(draft?.body ?? '');
    setTagsRaw(draft?.tags.join(' ') ?? '');
    setOriginalLinkDraft(draft?.originalLink ?? '');
  }, []);

  const refresh = useCallback(
    async (explicitId?: string, targetPlatform?: V3DistPlatform) => {
      loadAbort.current?.abort();
      const controller = new AbortController();
      loadAbort.current = controller;
      setLoading(true);
      setError('');
      try {
        const list = await v3DeliveryList(rpc, accountId, controller.signal);
        if (controller.signal.aborted) return;
        setArticles(list.items);
        const artId = explicitId || selectedId || list.items[0]?.id || '';
        if (!artId) {
          setView(null);
          return;
        }
        if (artId !== selectedId) setSelectedId(artId);
        const loaded = await v3DistributionRead(rpc, accountId, artId, controller.signal);
        if (controller.signal.aborted) return;
        setView(loaded);
        syncFormForPlatform(loaded, targetPlatform ?? platform);
      } catch (err) {
        if (!controller.signal.aborted) setError(errorMessage(err));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [accountId, platform, rpc, selectedId, syncFormForPlatform],
  );

  useEffect(() => {
    void refresh(initialArticleId);
    return () => loadAbort.current?.abort();
  }, [initialArticleId]);

  const handleSelectPlatform = (nextPlatform: V3DistPlatform) => {
    setPlatform(nextPlatform);
    setError('');
    setNotice('');
    if (view) syncFormForPlatform(view, nextPlatform);
  };

  const handleAdapt = async () => {
    if (!view || busyAction) return;
    setBusyAction('adapt');
    setError('');
    setNotice('');
    try {
      const next = await v3DistributionAdapt(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.record.revision,
        platform,
        ...(extraInstruction.trim() ? { extraInstruction: extraInstruction.trim() } : {}),
      });
      setView(next);
      syncFormForPlatform(next, platform);
      setNotice(`已按「${V3_DIST_PLATFORM_META[platform].label}」风格完成 AI 改稿，可微调后一键复制或导出。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSave = async (): Promise<V3DistributionView | null> => {
    if (!view || busyAction) return null;
    if (!titleDraft.trim() || !bodyDraft.trim()) {
      setError('请先生成或填写平台标题与正文后再保存。');
      return null;
    }
    setBusyAction('save');
    setError('');
    setNotice('');
    try {
      const next = await v3DistributionSave(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.record.revision,
        platform,
        title: titleDraft.trim(),
        body: bodyDraft.trim(),
        tags: parseTagsInput(tagsRaw),
        coverHook: coverHookDraft.trim(),
        originalLink: platform === 'xhs' ? '' : originalLinkDraft.trim(),
      });
      setView(next);
      syncFormForPlatform(next, platform);
      setNotice(`「${V3_DIST_PLATFORM_META[platform].shortLabel}」版本已保存。`);
      return next;
    } catch (err) {
      setError(errorMessage(err));
      return null;
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopy = async () => {
    if (!view || busyAction) return;
    if (!titleDraft.trim() || !bodyDraft.trim()) {
      setError('当前平台尚未生成或填写正文。');
      return;
    }
    const tags = parseTagsInput(tagsRaw);
    const formatted = formatChannelCopyText(platform, titleDraft, bodyDraft, tags, originalLinkDraft);
    try {
      await navigator.clipboard.writeText(formatted);
    } catch {
      setError('无法写入系统剪贴板，请改用「导出 Markdown」或手动复制。');
      return;
    }
    const savedDraft = view.record.drafts[platform];
    if (savedDraft) {
      try {
        const next = await v3DistributionMarkExported(rpc, {
          account_id: accountId,
          articleId: view.article.id,
          revision: view.record.revision,
          platform,
        });
        setView(next);
      } catch {
        /* copy already succeeded */
      }
    }
    setNotice(`已复制「${V3_DIST_PLATFORM_META[platform].shortLabel}」完整分发文案（含标题、正文与 #标签），可直接粘贴发布。`);
  };

  const handleExportFile = async () => {
    if (!view || busyAction) return;
    if (!titleDraft.trim() || !bodyDraft.trim()) {
      setError('当前平台尚未生成或填写正文。');
      return;
    }
    const tags = parseTagsInput(tagsRaw);
    const formatted = formatChannelCopyText(platform, titleDraft, bodyDraft, tags, originalLinkDraft);
    const safeTitle = titleDraft.trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 48) || 'article';
    saveFile(
      new Blob([formatted], { type: 'text/markdown;charset=utf-8' }),
      `${safeTitle}-${V3_DIST_PLATFORM_META[platform].shortLabel}.md`,
    );
    const savedDraft = view.record.drafts[platform];
    if (savedDraft) {
      try {
        const next = await v3DistributionMarkExported(rpc, {
          account_id: accountId,
          articleId: view.article.id,
          revision: view.record.revision,
          platform,
        });
        setView(next);
      } catch {
        /* download already triggered */
      }
    }
    setNotice(`已导出「${V3_DIST_PLATFORM_META[platform].shortLabel}」分发稿 Markdown 文件。`);
  };

  const handleClear = async () => {
    if (!view || busyAction) return;
    setBusyAction('clear');
    setError('');
    setNotice('');
    try {
      const next = await v3DistributionClear(rpc, {
        account_id: accountId,
        articleId: view.article.id,
        revision: view.record.revision,
        platform,
      });
      setView(next);
      syncFormForPlatform(next, platform);
      setNotice(`已清空「${V3_DIST_PLATFORM_META[platform].shortLabel}」草稿。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const parsedTags = useMemo(() => parseTagsInput(tagsRaw), [tagsRaw]);
  const meta = V3_DIST_PLATFORM_META[platform];
  const bodyCharCount = bodyDraft.replace(/\s+/g, '').length;

  if (loading && !view) {
    return (
      <div className="v3-dist-page" data-testid="v3-dist-loading">
        <div className="v3-dist-topbar">
          <span>正在加载多渠道分发工作台…</span>
        </div>
      </div>
    );
  }

  if (!articles || articles.length === 0 || !view) {
    return (
      <div className="v3-page" data-testid="v3-dist-empty">
        <header className="v3-hero v3-hero--slim">
          <h1>多渠道分发工作台</h1>
          <p>当前工作账号尚无可分发母稿，请先在新稿创作或编辑器中完成至少一篇正文。</p>
        </header>
        <Card title="暂无可分发母稿">
          <Empty icon="send">完成母稿写作后，即可一键改写为小红书、知乎与今日头条原生版本并复制导出。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'compose' })}>
            前往新稿创作
          </StudioButton>
        </Card>
      </div>
    );
  }

  const activeDraft = view.record.drafts[platform];
  const activeStatus = view.statuses[platform];

  return (
    <div className="v3-dist-page" data-testid="v3-distribution-workspace">
      <header className="v3-dist-topbar">
        <div className="v3-dist-topbar__left">
          <button
            type="button"
            className="v3-dist-btn"
            data-testid="v3-dist-back-layout"
            onClick={() => navigate({ kind: 'layout', articleId: view.article.id })}
          >
            <Icon name="arrow-left" size={12} />
            <span>公众号排版</span>
          </button>
          <select
            aria-label="选择要多渠道分发的母稿"
            className="v3-dist-select"
            data-testid="v3-dist-article-select"
            value={view.article.id}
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
          <span className="v3-dist-pill v3-dist-pill--neutral">母稿 {view.article.charCount.toLocaleString('zh-Hans-CN')} 字</span>
        </div>

        <div className="v3-dist-topbar__right">
          {view.textModelReady ? (
            <span className="v3-dist-pill v3-dist-pill--ok">改稿模型：{view.activeTextModel}</span>
          ) : (
            <button
              type="button"
              className="v3-dist-pill v3-dist-pill--warn"
              onClick={() => navigate({ kind: 'settings', section: 'llm' })}
            >
              <Icon name="triangle-alert" size={12} />
              <span>文本模型未配置 · 点击设置</span>
            </button>
          )}
        </div>
      </header>

      <div className="v3-dist-subbar">
        <div className="v3-dist-tabs" role="tablist" aria-label="目标分发平台">
          {V3_DIST_PLATFORMS.map((p) => {
            const st = view.statuses[p];
            const dotCls =
              st === 'ready'
                ? 'v3-dist-tab-dot v3-dist-tab-dot--ready'
                : st === 'stale'
                  ? 'v3-dist-tab-dot v3-dist-tab-dot--stale'
                  : 'v3-dist-tab-dot';
            return (
              <button
                key={p}
                type="button"
                role="tab"
                className="v3-dist-tab"
                data-testid={`v3-dist-tab-${p}`}
                aria-selected={platform === p}
                onClick={() => handleSelectPlatform(p)}
              >
                <span className={dotCls} aria-hidden="true" />
                <span>{V3_DIST_PLATFORM_META[p].label}</span>
              </button>
            );
          })}
        </div>
        <span
          className={
            activeStatus === 'ready'
              ? 'v3-dist-pill v3-dist-pill--ok'
              : activeStatus === 'stale'
                ? 'v3-dist-pill v3-dist-pill--warn'
                : 'v3-dist-pill v3-dist-pill--neutral'
          }
          data-testid="v3-dist-status-badge"
        >
          {statusLabel(activeStatus, activeDraft?.exportedAt)}
        </span>
      </div>

      {error ? (
        <div className="v3-dist-banner v3-dist-banner--error" role="alert" data-testid="v3-dist-error">
          <span>{error}</span>
          <button type="button" className="v3-dist-btn" onClick={() => setError('')}>
            知道了
          </button>
        </div>
      ) : null}

      {notice ? (
        <div className="v3-dist-banner v3-dist-banner--ok" role="status" data-testid="v3-dist-notice">
          <span>{notice}</span>
          <button type="button" className="v3-dist-btn" onClick={() => setNotice('')}>
            关闭
          </button>
        </div>
      ) : null}

      <div className="v3-dist-split">
        <section className="v3-dist-main" aria-label="跨平台改写编辑区">
          <div className="v3-dist-guide">
            <div className="v3-dist-guide__top">
              <strong>
                {meta.label} · 建议 {meta.targetChars}
              </strong>
            </div>
            <p className="v3-dist-guide__desc">{meta.toneGuide}</p>
            <div className="v3-dist-adapt-row">
              <input
                type="text"
                aria-label="本次改稿补充要求（可选）"
                data-testid="v3-dist-instruction-input"
                placeholder="可选补充要求，例如：更口语化、突出家属陪诊视角、控制在 600 字内"
                value={extraInstruction}
                onChange={(e) => setExtraInstruction(e.target.value)}
              />
              <button
                type="button"
                className="v3-dist-btn v3-dist-btn--brand"
                data-testid="v3-dist-adapt"
                disabled={Boolean(busyAction) || !view.textModelReady}
                onClick={() => void handleAdapt()}
              >
                <Icon name={busyAction === 'adapt' ? 'loader-circle' : 'wand-sparkles'} size={12} />
                <span>{busyAction === 'adapt' ? 'AI 改写中…' : activeDraft ? '重新 AI 改写' : 'AI 一键改写当前平台'}</span>
              </button>
            </div>
          </div>

          <div className="v3-dist-editor-card">
            <label className="v3-dist-field">
              <span className="v3-dist-field__head">
                <span>平台标题</span>
                <small className={titleDraft.trim().length > meta.titleLimit ? 'is-over' : undefined}>
                  {titleDraft.trim().length} / 建议 ≤{meta.titleLimit} 字
                </small>
              </span>
              <input
                data-testid="v3-dist-title-input"
                placeholder={`输入或 AI 生成${meta.shortLabel}标题`}
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
              />
            </label>

            <label className="v3-dist-field">
              <span className="v3-dist-field__head">
                <span>首图 / 封面短标语（可选）</span>
                <small>{coverHookDraft.trim().length} 字</small>
              </span>
              <input
                data-testid="v3-dist-hook-input"
                placeholder="例如：13.5%停针≠治愈，先看清3条红线"
                value={coverHookDraft}
                onChange={(e) => setCoverHookDraft(e.target.value)}
              />
            </label>

            <label className="v3-dist-field">
              <span className="v3-dist-field__head">
                <span>平台正文</span>
                <small>{bodyCharCount.toLocaleString('zh-Hans-CN')} 字</small>
              </span>
              <textarea
                data-testid="v3-dist-body-input"
                placeholder={`点击上方「AI 一键改写当前平台」自动生成${meta.label}正文，或在此直接编辑。`}
                value={bodyDraft}
                onChange={(e) => setBodyDraft(e.target.value)}
              />
            </label>

            <label className="v3-dist-field">
              <span className="v3-dist-field__head">
                <span>话题标签（空格或逗号分隔）</span>
                <small>{parsedTags.length} / 12 个</small>
              </span>
              <input
                data-testid="v3-dist-tags-input"
                placeholder="阅读笔记 新书推荐 城市书店"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
              />
              {parsedTags.length > 0 ? (
                <div className="v3-dist-tag-preview">
                  {parsedTags.map((tag) => (
                    <span key={tag} className="v3-dist-tag-chip">
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </label>

            {meta.allowsOriginalLink ? (
              <label className="v3-dist-field">
                <span className="v3-dist-field__head">
                  <span>公众号原文链接（可选 · 仅允许 mp.weixin.qq.com）</span>
                </span>
                <input
                  data-testid="v3-dist-link-input"
                  placeholder="https://mp.weixin.qq.com/s/..."
                  value={originalLinkDraft}
                  onChange={(e) => setOriginalLinkDraft(e.target.value)}
                />
              </label>
            ) : null}

            <div className="v3-dist-actions">
              <button
                type="button"
                className="v3-dist-btn v3-dist-btn--brand"
                data-testid="v3-dist-copy"
                disabled={Boolean(busyAction) || !bodyDraft.trim()}
                onClick={() => void handleCopy()}
              >
                <Icon name="copy" size={12} />
                <span>一键复制分发文案</span>
              </button>
              <button
                type="button"
                className="v3-dist-btn"
                data-testid="v3-dist-export"
                disabled={Boolean(busyAction) || !bodyDraft.trim()}
                onClick={() => void handleExportFile()}
              >
                <Icon name="file-text" size={12} />
                <span>导出 Markdown</span>
              </button>
              <button
                type="button"
                className="v3-dist-btn"
                data-testid="v3-dist-save"
                disabled={Boolean(busyAction) || !titleDraft.trim() || !bodyDraft.trim()}
                onClick={() => void handleSave()}
              >
                <Icon name="check" size={12} />
                <span>{busyAction === 'save' ? '保存中…' : '保存修改'}</span>
              </button>
              {activeDraft ? (
                <button
                  type="button"
                  className="v3-dist-btn v3-dist-btn--push"
                  data-testid="v3-dist-clear"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleClear()}
                >
                  清空重置
                </button>
              ) : null}
            </div>
          </div>
        </section>

        <aside className="v3-dist-preview-pane" aria-label="目标平台效果预览与分发进度">
          <h2>{meta.shortLabel}卡片预览</h2>

          <div className="v3-dist-mock-card" data-testid="v3-dist-preview-card">
            {platform === 'xhs' ? (
              <div className="v3-dist-mock-cover">
                <small>小红书首图文字建议 · 3:4</small>
                <strong>{coverHookDraft.trim() || titleDraft.trim() || '等待生成小红书首图短标语'}</strong>
              </div>
            ) : null}
            <div className="v3-dist-mock-body">
              <h3 className="v3-dist-mock-title">{titleDraft.trim() || `尚未生成${meta.shortLabel}标题`}</h3>
              <p className="v3-dist-mock-text">
                {bodyDraft.trim()
                  ? formatPreviewText(bodyDraft)
                  : `点击左侧「AI 一键改写当前平台」即可按${meta.shortLabel}读者习惯重构母稿。`}
              </p>
              {parsedTags.length > 0 ? (
                <div className="v3-dist-mock-tags">
                  {parsedTags.map((tag) => (
                    <span key={tag}>#{tag}</span>
                  ))}
                </div>
              ) : null}
              {meta.allowsOriginalLink && originalLinkDraft.trim() ? (
                <div className="v3-dist-mock-link">原文出处：{originalLinkDraft.trim()}</div>
              ) : null}
            </div>
          </div>

          <section className="v3-dist-checklist" data-testid="v3-dist-checklist">
            <h3>全渠道分发进度</h3>
            <div className="v3-dist-check-row">
              <button type="button" onClick={() => navigate({ kind: 'layout', articleId: view.article.id })}>
                微信公众号（P05 排版）
              </button>
              <span className={view.article.layoutRevision > 0 ? 'v3-dist-pill v3-dist-pill--ok' : 'v3-dist-pill v3-dist-pill--neutral'}>
                {view.article.layoutRevision > 0 ? `已排版 r${view.article.layoutRevision}` : '待排版'}
              </span>
            </div>
            {V3_DIST_PLATFORMS.map((p) => {
              const st = view.statuses[p];
              const draft = view.record.drafts[p];
              return (
                <div key={p} className="v3-dist-check-row">
                  <button type="button" onClick={() => handleSelectPlatform(p)}>
                    {V3_DIST_PLATFORM_META[p].label}
                  </button>
                  <span
                    className={
                      st === 'ready'
                        ? 'v3-dist-pill v3-dist-pill--ok'
                        : st === 'stale'
                          ? 'v3-dist-pill v3-dist-pill--warn'
                          : 'v3-dist-pill v3-dist-pill--neutral'
                    }
                  >
                    {statusLabel(st, draft?.exportedAt)}
                  </span>
                </div>
              );
            })}
          </section>
        </aside>
      </div>
    </div>
  );
}
