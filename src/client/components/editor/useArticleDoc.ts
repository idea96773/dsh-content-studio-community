import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ArticleDetail } from '@/shared/contract';
import type { RewriteDecision, RewriteReceipt } from '@/shared/article-rewrite';
import type { WewriteRpc } from '../../lib/rpc';

/**
 * 文章文档 hook（编辑器数据面，自 editor-panel 拆出）：
 * 加载（article/get，可重试）→ 本地编辑态 → 自动保存（1.2s 停顿节流）
 * → 预览（300ms 防抖 + 中止上次请求）。
 * 标题/主题元数据变更（重命名）由调用方经 applyDetail 回填。
 */

const PREVIEW_DEBOUNCE_MS = 300;
const AUTOSAVE_DEBOUNCE_MS = 1200;

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

type Draft = { article: ArticleDetail; markdown: string; theme: string; session: string };
type Write = { draft: Draft; done: Promise<ArticleDetail> };
// A reopened editor may mount before the previous editor's final save returns.
const writesByConnection = new WeakMap<WewriteRpc, Map<string, Write>>();
function articleWrites(rpc: WewriteRpc) {
  let writes = writesByConnection.get(rpc);
  if (!writes) {
    writes = new Map<string, Write>();
    writesByConnection.set(rpc, writes);
  }
  return writes;
}

const openEditors = new WeakMap<WewriteRpc, Set<() => Promise<ArticleDetail> | undefined>>();
export async function saveBeforeAccountSwitch(rpc: WewriteRpc) {
  const mounted = [...(openEditors.get(rpc) ?? [])];
  for (const flush of mounted) flush();
  await Promise.all([...articleWrites(rpc).values()].map(write => write.done));
}

export function useArticleDoc(rpc: WewriteRpc, articleId: string) {
  const [article, setArticle] = useState<ArticleDetail | undefined>();
  const [loadError, setLoadError] = useState<string | undefined>();
  const [retryCount, setRetryCount] = useState(0);
  const [markdown, setMarkdown] = useState('');
  const [theme, setThemeValue] = useState('professional-clean');
  const [trialTheme, setTrialTheme] = useState<string>();
  const session = useMemo(() => crypto.randomUUID(), [rpc,articleId]);
  const activeSession = useRef(session);
  activeSession.current = session;
  const lastSaved = useRef<ArticleDetail>();
  const [saveError, setSaveError] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [previewHtml, setPreviewHtml] = useState<string | undefined>();
  const [previewIssue, setPreviewIssue] = useState('');
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    let alive = true;
    setArticle(undefined);
    setLoadError(undefined);
    setTrialTheme(undefined);
    setPreviewHtml(undefined);
    const previous = articleWrites(rpc).get(articleId);
    async function load() {
      if (!previous) return rpc.call<ArticleDetail>('article/get', { id: articleId });
      try {
        return await previous.done;
      } catch (error) {
        // Keep an unsaved edit available for an explicit retry after navigation.
        if (alive) {
          pending.current = previous.draft;
          setSaveError(error instanceof Error ? error.message : String(error));
          setSaveState('error');
        }
        return {
          ...previous.draft.article,
          markdown: previous.draft.markdown,
          theme: previous.draft.theme,
        };
      }
    }
    void load()
      .then((detail) => {
        if (!alive) return;
        setArticle(detail);
        setMarkdown(detail.markdown);
        setThemeValue(detail.theme);
      })
      .catch((error: unknown) => {
        if (alive) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
    };
  }, [rpc, articleId, retryCount]);

  // A route or native session change can unmount this editor during the debounce.
  // Keep the final edit available to the cleanup without scheduling a second write.
  const timer = useRef<number>();
  const pending = useRef<Draft>();
  const revision = useRef(0);
  const mounted = useRef(false);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const draft = pending.current;
    if (!draft) return;
    pending.current = undefined;
    const version = revision.current;
    if (mounted.current) setSaveState('saving');
    const { id, slug, title, digest } = draft.article;
    const writes = articleWrites(rpc);
    const previous = writes.get(id);
    const save = (base?: ArticleDetail) =>
      rpc.call<ArticleDetail>('article/save', {
        id,
        expectedUpdatedAt: base?.updatedAt ?? draft.article.updatedAt,
        editSession: draft.session,
        slug,
        title,
        digest,
        markdown: draft.markdown,
        theme: draft.theme,
      });
    // Rebase only on our own acknowledged serial write, never on a competing window.
    const ownBase = lastSaved.current;
    const known = ownBase?.id === id && ownBase.updatedAt > draft.article.updatedAt ? ownBase : draft.article;
    const done = previous ? previous.done.then(saved => save(previous.draft.session === draft.session ? saved : known),
      () => save(known)) : save(known);
    writes.set(id, { draft, done });
    void done
      .then((saved) => {
        lastSaved.current = saved;
        if (writes.get(id)?.done === done) writes.delete(id);
        if (!mounted.current || version !== revision.current) return;
        setArticle(saved);
        setSaveError('');
        setSaveState('saved');
      })
      .catch((error: unknown) => {
        if (version !== revision.current) return;
        pending.current = draft;
        if (mounted.current) {
          setSaveError(error instanceof Error ? error.message : String(error));
          setSaveState('error');
        }
      });
    return done;
  }, [rpc]);

  useEffect(() => {
    mounted.current = true;
    const editors=openEditors.get(rpc) ?? new Set();
    editors.add(flush);openEditors.set(rpc,editors);
    return () => {
      mounted.current = false;
      editors.delete(flush);
      flush();
    };
  }, [flush,rpc]);

  const queueEdit = (nextMarkdown: string, nextTheme: string) => {
    if (!article) return;
    revision.current++;
    pending.current = { article, markdown: nextMarkdown, theme: nextTheme, session };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, AUTOSAVE_DEBOUNCE_MS);
  };
  const handleMarkdownChange = (next: string) => {
    setMarkdown(next);
    queueEdit(next, theme);
  };
  const setTheme = (next: string) => {
    setTrialTheme(undefined);
    if (next === theme) return;
    setThemeValue(next);
    queueEdit(markdown, next);
    return flush();
  };
  const discardPendingSave = () => {
    revision.current++;
    window.clearTimeout(timer.current);
    pending.current = undefined;
    articleWrites(rpc).delete(articleId);
  };

  const reloadSaved = async () => {
    // Keep the local draft available if the reload itself fails.
    const startingRevision = revision.current;
    const write = articleWrites(rpc).get(articleId);
    if (write) await write.done.catch(() => undefined);
    const saved = await rpc.call<ArticleDetail>('article/get', {id:articleId});
    if (!mounted.current) return;
    if (startingRevision !== revision.current) throw Error('重新加载期间有新的本地编辑，请先保留修改再重新加载。');
    discardPendingSave();
    lastSaved.current = saved;
    setArticle(saved);
    setMarkdown(saved.markdown);
    setThemeValue(saved.theme);
    setTrialTheme(undefined);
    setSaveError('');
    setSaveState('saved');
  };

  const finishEdits = () => flush() ?? articleWrites(rpc).get(articleId)?.done;

  const savedRewriteBase = async () => {
    const startingRevision = revision.current;
    const saved = await finishEdits() ?? article;
    if (!mounted.current || activeSession.current !== session || !saved || saved.id !== articleId || revision.current !== startingRevision) {
      throw Error('母稿有新的本地编辑，请重新划选原文。');
    }
    return saved;
  };

  const decideRewrite = async (request: RewriteDecision) => {
    const startingRevision = revision.current;
    if (request.action !== 'reject') {
      const base = await savedRewriteBase();
      if (base.updatedAt !== request.expectedUpdatedAt) throw Error('母稿版本已变化，请重新核对选区。');
    }
    const result = await rpc.call<RewriteReceipt>('article/rewrite', request);
    if (request.action !== 'reject' && mounted.current && activeSession.current === session && revision.current === startingRevision) {
      lastSaved.current = result.article;
      setArticle(result.article);
      setMarkdown(result.article.markdown);
      setThemeValue(result.article.theme);
      setSaveError('');
      setSaveState('saved');
    }
    return result;
  };

  const previewTheme = trialTheme ?? theme;
  const previewId = article?.id;
  const title = article?.title;
  const digest = article?.digest;
  // 预览：300ms 防抖 + 上一次请求中止（<1s 本地刷新口径不变）。
  useEffect(() => {
    if (!previewId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPreviewing(true);
      rpc
        .call<{ html: string; missingImages?: number }>('article/preview', { articleId: previewId, markdown, theme: previewTheme, title, digest }, controller.signal)
        .then(result => {
          if (controller.signal.aborted) return;
          setPreviewHtml(result.html);
          setPreviewIssue(result.missingImages ? result.missingImages + ' 处配图没有可用的本地快照，请检查正文及资料版本。' : '');
        })
        .catch(() => {
          if (!controller.signal.aborted) { setPreviewHtml(undefined); setPreviewIssue('预览读取失败，请检查账号和资料授权后重试。'); }
        })
        .finally(() => { if (!controller.signal.aborted) setPreviewing(false); });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [previewId, title, digest, markdown, previewTheme, rpc]);

  return {
    article,
    setArticle,
    loadError,
    retryLoad: () => setRetryCount((count) => count + 1),
    markdown,
    handleMarkdownChange,
    theme,
    setTheme,
    trialTheme,
    setTrialTheme,
    saveState,
    saveError,
    reloadSaved,
    retrySave: flush,
    finishEdits,
    savedRewriteBase,
    decideRewrite,
    discardPendingSave,
    previewHtml,
    previewIssue,
    previewing,
  };
}
