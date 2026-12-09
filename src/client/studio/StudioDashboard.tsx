import { useEffect, useMemo, useState } from 'react';
import type { DeliveryList } from '@/shared/delivery';
import type { LibraryList } from '@/shared/library';
import { Icon } from '../components/Icon';
import { useAccountContext } from './account-context';
import { useStore } from '../store';
import { Empty, StudioButton } from './ui';
import './v3/v3-workspace.css';

const PREFILL_TOPIC_KEY = 'dsh-studio.v3-prefill-topic';
const PREFILL_ACTION_KEY = 'dsh-studio.v3-prefill-action';

function formatRelative(iso?: string): string {
  if (!iso) return '近期更新';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '近期更新';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 2) return '刚刚更新';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function StudioDashboard() {
  const { snapshot, navigate, refreshSnapshot } = useStore();
  const accounts = useAccountContext();
  const account = accounts?.directory.current;
  const rpc = accounts?.strategyRpc;

  const [prompt, setPrompt] = useState('');
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const [selectedSkill, setSelectedSkill] = useState<'medical' | 'general'>('medical');
  const [draftTab, setDraftTab] = useState<'all' | 'pending' | 'editing'>('all');
  const [draftQuery, setDraftQuery] = useState('');

  const [library, setLibrary] = useState<LibraryList | null>(null);
  const [topicCount, setTopicCount] = useState<number | null>(null);
  const [reviews, setReviews] = useState<DeliveryList>();

  useEffect(() => {
    if (!account || !rpc) return;
    let pending: AbortController | undefined;
    function refresh() {
      pending?.abort();
      const operation = new AbortController();
      pending = operation;
      void rpc!
        .call<LibraryList>('library/list', { account_id: account }, operation.signal)
        .then((result) => {
          if (!operation.signal.aborted) setLibrary(result);
        })
        .catch(() => {
          if (!operation.signal.aborted) setLibrary(null);
        });
      void rpc!
        .call<DeliveryList>('delivery/list', { account_id: account }, operation.signal)
        .then((rows) => {
          if (!operation.signal.aborted) setReviews(rows);
        })
        .catch(() => {
          if (!operation.signal.aborted) setReviews(undefined);
        });
      void rpc!
        .call<{ count: number }>('topic/count', { account_id: account }, operation.signal)
        .then((result) => {
          if (!operation.signal.aborted) setTopicCount(result.count);
        })
        .catch(() => {
          if (!operation.signal.aborted) setTopicCount(null);
        });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [rpc, account]);

  function launchCompose(
    entry: 'materials' | 'title' | 'manuscript',
    action?: 'paste' | 'library' | 'topic',
  ) {
    setAddMenuOpen(false);
    setSkillMenuOpen(false);
    try {
      if (prompt.trim()) {
        window.sessionStorage.setItem(PREFILL_TOPIC_KEY, prompt.trim());
      } else {
        window.sessionStorage.removeItem(PREFILL_TOPIC_KEY);
      }
      if (action) {
        window.sessionStorage.setItem(PREFILL_ACTION_KEY, action);
      } else {
        window.sessionStorage.removeItem(PREFILL_ACTION_KEY);
      }
    } catch {
      /* sessionStorage optional */
    }
    navigate({ kind: 'compose', entry });
  }

  const snapshotArticles = snapshot.status === 'ready' ? snapshot.data.articles : [];
  const deliveryById = useMemo(
    () => new Map((reviews?.items ?? []).map((row) => [row.id, row])),
    [reviews],
  );

  const combinedDrafts = useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        title: string;
        updatedAt?: string;
        layoutRevision: number;
        versionNumber: number;
        pending: boolean;
        blocked: boolean;
      }
    >();
    for (const art of snapshotArticles) {
      const del = deliveryById.get(art.id);
      map.set(art.id, {
        id: art.id,
        title: art.title,
        updatedAt: art.updatedAt,
        layoutRevision: del?.layoutRevision ?? 0,
        versionNumber: del?.versionNumber ?? 1,
        pending: del ? !del.approved : true,
        blocked: del?.reviewState === 'blocked',
      });
    }
    for (const del of reviews?.items ?? []) {
      if (!map.has(del.id)) {
        map.set(del.id, {
          id: del.id,
          title: del.title,
          layoutRevision: del.layoutRevision ?? 0,
          versionNumber: del.versionNumber ?? 1,
          pending: !del.approved,
          blocked: del.reviewState === 'blocked',
        });
      }
    }
    return [...map.values()].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }, [snapshotArticles, deliveryById, reviews]);

  const filteredDrafts = useMemo(() => {
    const q = draftQuery.trim().toLowerCase();
    return combinedDrafts.filter((row) => {
      if (draftTab === 'pending' && row.layoutRevision <= 0) return false;
      if (draftTab === 'editing' && row.layoutRevision > 0) return false;
      if (q && !row.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [combinedDrafts, draftTab, draftQuery]);

  const pendingCount = combinedDrafts.filter((d) => d.layoutRevision > 0).length;
  const editingCount = combinedDrafts.length - pendingCount;

  return (
    <div className="v3-home" data-testid="studio-dashboard-v2">
      {snapshot.status === 'error' && (
        <div role="alert" className="v3-alert v3-alert--err">
          <span>工作区数据读取失败</span>
          <StudioButton onClick={() => void refreshSnapshot()}>重试</StudioButton>
        </div>
      )}

      {/* P01 上半区：居中极简创作输入与素材导入坞 */}
      <section className="v3-home-hero" aria-label="极简创作工作台">
        <div className="v3-home-hero__head">
          <h1>今天，写点什么？</h1>
          <p>导入一篇或多篇参考素材，按原始写作方法串联完成标题、约 1,600 字正文、精修与公众号排版交付。</p>
        </div>

        <div className="v3-composer-card">
          <textarea
            className="v3-composer-input"
            rows={3}
            aria-label="输入创作主题或粘贴核心要求"
            placeholder="输入你想写的主题、读者痛点或使用场景（也可留空，直接添加参考文章开始生成标题）…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />

          <div className="v3-composer-dock">
            <div className="v3-composer-dock__left">
              <div className="v3-popover-wrap">
                <button
                  type="button"
                  className="v3-dock-btn"
                  aria-expanded={addMenuOpen}
                  onClick={() => {
                    setAddMenuOpen((v) => !v);
                    setSkillMenuOpen(false);
                  }}
                >
                  <Icon name="plus" size={16} />
                  <span>添加素材</span>
                  <Icon name="chevron-down" size={12} />
                </button>
                {addMenuOpen && (
                  <div className="v3-dock-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => launchCompose('materials')}
                    >
                      <Icon name="folder" size={16} />
                      <span>
                        <strong>导入本地 MD / TXT</strong>
                        <small>支持多选与 EasyWechatDownload 目录文件</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => launchCompose('materials', 'paste')}
                    >
                      <Icon name="file-text" size={16} />
                      <span>
                        <strong>粘贴多篇正文</strong>
                        <small>直接粘贴参考文章，全文直传无隐式截断</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => launchCompose('materials', 'library')}
                    >
                      <Icon name="inbox" size={16} />
                      <span>
                        <strong>从素材库中选（{library?.items.length ?? 0}）</strong>
                        <small>复用已导入的账号素材与公众号参考稿</small>
                      </span>
                    </button>
                  </div>
                )}
              </div>

              <div className="v3-popover-wrap">
                <button
                  type="button"
                  className="v3-dock-btn v3-dock-btn--skill"
                  aria-expanded={skillMenuOpen}
                  onClick={() => {
                    setSkillMenuOpen((v) => !v);
                    setAddMenuOpen(false);
                  }}
                >
                  <Icon name="sparkles" size={16} />
                  <span>
                    Skill · {selectedSkill === 'medical' ? '通用选题标题' : '通用科普标题'}
                  </span>
                  <Icon name="chevron-down" size={12} />
                </button>
                {skillMenuOpen && (
                  <div className="v3-dock-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSelectedSkill('medical');
                        setSkillMenuOpen(false);
                      }}
                    >
                      <Icon name="shield-check" size={16} />
                      <span>
                        <strong>通用选题标题 Skill（默认）</strong>
                        <small>15 候选 + Top 5 推荐 + 6 维评分 + 3 组 A/B 对照</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSkillMenuOpen(false);
                        navigate({ kind: 'titles' });
                      }}
                    >
                      <Icon name="file-pen" size={16} />
                      <span>
                        <strong>查看标题 Skill 原件与设置</strong>
                        <small>核对 SHA-256 指纹与提示词方法论原件</small>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              className="cs-button cs-primary v3-composer-cta"
              data-testid="dashboard-entry-materials"
              onClick={() => launchCompose('materials')}
            >
              <Icon name="wand-sparkles" size={16} />
              <span>开始生成标题</span>
            </button>
          </div>
        </div>

        <div className="v3-home-links" aria-label="快捷直达入口">
          <button
            type="button"
            className="v3-link-btn"
            data-testid="dashboard-entry-title"
            onClick={() => launchCompose('title')}
          >
            已有标题？跳过标题生成直接写正文 →
          </button>
          <span className="v3-link-dot" aria-hidden="true">·</span>
          <button
            type="button"
            className="v3-link-btn"
            data-testid="dashboard-entry-manuscript"
            onClick={() => launchCompose('manuscript')}
          >
            已有母稿？直接编辑精修或待审稿排版 →
          </button>
        </div>
      </section>

      {/* P01 下半区：继续写作与最近草稿 */}
      <section className="v3-home-drafts" aria-label="继续写作与最近草稿">
        <header className="v3-home-drafts__head">
          <div className="v3-home-drafts__left">
            <h2>继续写作与最近草稿</h2>
            <div className="v3-segmented" role="tablist" aria-label="草稿状态筛选">
              <button
                type="button"
                role="tab"
                aria-selected={draftTab === 'all'}
                onClick={() => setDraftTab('all')}
              >
                全部 {combinedDrafts.length}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={draftTab === 'editing'}
                onClick={() => setDraftTab('editing')}
              >
                待精修 {editingCount}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={draftTab === 'pending'}
                onClick={() => setDraftTab('pending')}
              >
                待排版交付 {pendingCount}
              </button>
            </div>
            <div className="v3-home-stats">
              <button
                type="button"
                className="v3-stat-chip"
                onClick={() => navigate({ kind: 'topic-center' })}
              >
                <span>选题储备</span>
                <strong>{topicCount ?? '—'}</strong>
              </button>
              <button
                type="button"
                className="v3-stat-chip"
                onClick={() => navigate({ kind: 'library' })}
              >
                <span>素材库</span>
                <strong>{library?.items.length ?? '—'}</strong>
              </button>
            </div>
          </div>

          <div className="v3-home-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              aria-label="筛选当前账号草稿"
              placeholder="筛选当前账号草稿…"
              value={draftQuery}
              onChange={(e) => setDraftQuery(e.target.value)}
            />
          </div>
        </header>

        {filteredDrafts.length === 0 ? (
          <div className="v3-home-empty">
            <Empty icon="file-pen">
              {combinedDrafts.length === 0
                ? '当前账号还没有草稿。在上方添加参考素材或直接输入标题即可开始第一篇文章。'
                : '没有符合当前筛选条件的草稿。'}
            </Empty>
          </div>
        ) : (
          <div className="v3-draft-list">
            {filteredDrafts.slice(0, 8).map((row) => (
              <article key={row.id} className="v3-draft-row">
                <div className="v3-draft-row__main">
                  <div className="v3-draft-row__top">
                    <strong className="v3-draft-row__title">{row.title}</strong>
                    <span
                      className={
                        row.blocked
                          ? 'v3-pill v3-pill--err'
                          : row.layoutRevision > 0
                            ? 'v3-pill v3-pill--brand'
                            : 'v3-pill'
                      }
                    >
                      {row.blocked
                        ? '来源需复核'
                        : row.layoutRevision > 0
                          ? `待排版交付 · r${row.layoutRevision}`
                          : `待精修 · v${row.versionNumber}`}
                    </span>
                  </div>
                  <div className="v3-draft-row__meta">
                    <span>母稿 v{row.versionNumber}</span>
                    <span>{formatRelative(row.updatedAt)}</span>
                  </div>
                </div>
                <div className="v3-draft-row__actions">
                  <StudioButton onClick={() => navigate({ kind: 'article', id: row.id })}>
                    精修
                  </StudioButton>
                  <button
                    type="button"
                    className="cs-button cs-primary v3-btn-sm"
                    onClick={() => navigate({ kind: 'layout', articleId: row.id })}
                  >
                    去排版导出
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
