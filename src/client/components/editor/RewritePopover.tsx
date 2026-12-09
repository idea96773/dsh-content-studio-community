import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { describeRpcFailure } from '../../lib/rpc';
import { Icon } from '../Icon';
import type { ArticleDetail } from '@/shared/contract';
import type { RewriteCandidate, RewriteDecision } from '@/shared/article-rewrite';
import { useStore } from '../../store';
import { diffUnits } from './paragraph-diff';

/**
 * AI 改写 popover（uiux v0.3 §3，视觉规格 uiux-v0.3-design §D2）：
 * 指令输入（Enter 提交）+ 4 快捷 chip（即点即发）+ 生成中态（主钮 spin/disabled）
 * + 取消（生成中=中止请求）。失败行内错误（不 toast）；Escape / 外点关闭。
 * 生成后并列展示原文、候选和医学事实变化，决策交给宿主重新校验。
 */

/** 快捷指令 chip：移除易诱导虚构医学细节的「更有数据感」，仅保留不改变事实的表达优化指令。 */
const QUICK_CHIPS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'colloquial', label: '更口语' },
  { id: 'condense', label: '精简表达' },
  { id: 'structure', label: '分点更清晰' },
  { id: 'cautious', label: '语气更克制客观' },
];

/** 契约上限：instruction ≤ 200 字符，超出截断（host 端 zod 会拒超长）。 */
const INSTRUCTION_MAX = 200;

function isConflictMessage(message: string): boolean {
  return /conflict|冲突|不一致|已更新|版本已变化|重新划选|状态已变化/i.test(message);
}

export interface RewriteTarget {
  /** CodeMirror 文档位置（UTF-16 偏移，与 doc 偏移同口径）。 */
  from: number;
  to: number;
  text: string;
  document: string;
  expectedUpdatedAt?: string;
}

/** CodeMirror counts normalized line breaks. The host checks exact UTF-16 offsets in the stored Markdown. */
function storedSelection(markdown: string, target: RewriteTarget) {
  if (markdown.replace(/\r\n?/g, '\n') !== target.document ||
      target.document.slice(target.from, target.to) !== target.text) {
    throw Error('母稿已更新，请重新划选原文。');
  }
  let from = target.from, to = target.to, extra = 0;
  for (const match of markdown.matchAll(/\r\n/g)) {
    const normalizedIndex = match.index! - extra++;
    if (normalizedIndex < target.from) from++;
    if (normalizedIndex < target.to) to++;
    else break;
  }
  return { from, to, text: markdown.slice(from, to) };
}

function RewriteComparison({before, after}: {before: string; after: string}) {
  const oldText = Array.from(before), newText = Array.from(after);
  const changes = useMemo(() => {
    const runs: {kind: 'same' | 'delete' | 'insert'; text: string}[] = [];
    for (const unit of diffUnits(Array.from(before), Array.from(after))) {
      const last = runs.at(-1);
      if (last?.kind === unit.kind) last.text += unit.text;
      else runs.push({kind: unit.kind, text: unit.text});
    }
    return runs;
  }, [before, after]);
  const line = (original: boolean) => {
    return (
      <div className={original ? 'ww-rewrite-diff__text ww-rewrite-diff__text--before' : 'ww-rewrite-diff__text ww-rewrite-diff__text--after'}>
        {changes.map(({kind, text}, i) => {
          if (kind === 'same') return text;
          if (original) return kind === 'delete' && <del key={i}>{text}</del>;
          return kind === 'insert' && <ins key={i}>{text}</ins>;
        })}
      </div>
    );
  };
  return (
    <div className="ww-rewrite-diff" data-testid="ww-rewrite-diff">
      <div className="ww-rewrite-diff__block">
        <div className="ww-rewrite-diff__label">
          <strong>原文</strong>
          <span>{oldText.length} 字</span>
        </div>
        {line(true)}
      </div>
      <div className="ww-rewrite-diff__block">
        <div className="ww-rewrite-diff__label">
          <strong>改写候选</strong>
          <span>{newText.length} 字</span>
        </div>
        {line(false)}
      </div>
    </div>
  );
}

export function RewritePopover({
  articleId,
  target,
  savedBase,
  left,
  top,
  decide,
  onCancel,
  onBusyChange,
  pendingExternalReview = false,
}: {
  articleId: string;
  target: RewriteTarget;
  savedBase: () => Promise<ArticleDetail>;
  /** 相对 .ww-editor 容器的定位（§D2-4 定位与避让规则）。 */
  left: number;
  top: number;
  decide: (request: RewriteDecision) => Promise<void>;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
  pendingExternalReview?: boolean;
}) {
  const { rpc } = useStore();
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyStage, setBusyStage] = useState('');
  const [error, setError] = useState('');
  const [conflictError, setConflictError] = useState(false);
  const [candidate, setCandidate] = useState<RewriteCandidate>();
  const [reviewed, setReviewed] = useState(false);
  const deciding = useRef(false);
  const rpcCall = rpc.call;
  const scopeRef = useRef({ rpcCall, articleId });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (scopeRef.current.rpcCall !== rpcCall || scopeRef.current.articleId !== articleId) {
      scopeRef.current = { rpcCall, articleId };
      abortRef.current?.abort();
      setCandidate(undefined);
      setReviewed(false);
      setError('');
      setConflictError(false);
      setBusy(false);
      setBusyStage('');
    }
  }, [rpcCall, articleId]);

  useEffect(() => {
    onBusyChange(false);
    // 外点关闭（§D2-6）：popover 外部 mousedown 即关（选区保留，只关面板不动文本）。
    // 挂载/卸载各执行一次（onCancel/onBusyChange 由父组件闭包持有，无需进依赖）。
    function onDocMouseDown(event: MouseEvent) {
      if (!deciding.current && popoverRef.current && !popoverRef.current.contains(event.target as Node)) onCancel();
    }
    document.addEventListener('mousedown', onDocMouseDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      abortRef.current?.abort();
      onBusyChange(false);
    };
    // 故意不列依赖：本 effect 只需挂载期执行一次
  }, []);

  async function submit(raw: string): Promise<void> {
    const value = raw.trim().slice(0, INSTRUCTION_MAX);
    if (!value || busy || abortRef.current) {
      // 空指令不灰按钮：点击聚焦输入（v2 §3-01 CTA enabled 策略）
      if (!value) inputRef.current?.focus();
      return;
    }
    const requestScope = { rpcCall, articleId };
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setBusyStage('等待自动保存完成…');
    onBusyChange(true);
    setError('');
    setConflictError(false);
    try {
      const base = await savedBase();
      if (controller.signal.aborted || scopeRef.current.rpcCall !== requestScope.rpcCall || scopeRef.current.articleId !== requestScope.articleId) {
        return;
      }
      if (base.id !== articleId || (target.expectedUpdatedAt !== undefined && target.expectedUpdatedAt !== base.updatedAt)) {
        throw Error('母稿已更新，请重新划选原文。');
      }
      setBusyStage('正在生成改写候选…');
      const result = await rpc.call<RewriteCandidate>('article/rewrite', {
        action: 'generate', articleId, expectedUpdatedAt: base.updatedAt,
        ...storedSelection(base.markdown, target), instruction: value,
      }, controller.signal);
      if (controller.signal.aborted || scopeRef.current.rpcCall !== requestScope.rpcCall || scopeRef.current.articleId !== requestScope.articleId) {
        return;
      }
      setReviewed(false);
      setCandidate(result);
    } catch (cause) {
      if (controller.signal.aborted || scopeRef.current.rpcCall !== requestScope.rpcCall || scopeRef.current.articleId !== requestScope.articleId) {
        return; // 用户中止或已切换账号/文章：忽略旧请求结果
      }
      const message = describeRpcFailure(cause).title;
      setError(message);
      setConflictError(isConflictMessage(message));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
        setBusyStage('');
        onBusyChange(false);
      }
    }
  }

  async function review(action: 'apply' | 'reject') {
    if (!candidate || deciding.current) return;
    const requestScope = { rpcCall, articleId };
    deciding.current = true;
    setBusy(true);
    setBusyStage(action === 'apply' ? '正在应用改写…' : '正在记录拒绝…');
    setError('');
    setConflictError(false);
    try {
      await decide({ action, articleId, candidateId: candidate.candidateId,
        expectedUpdatedAt: candidate.expectedUpdatedAt, ...(action === 'apply' && reviewed ? { reviewedFacts: true } : {}) });
    } catch (cause) {
      if (scopeRef.current.rpcCall !== requestScope.rpcCall || scopeRef.current.articleId !== requestScope.articleId) {
        return;
      }
      const message = describeRpcFailure(cause).title;
      setError(message);
      setConflictError(isConflictMessage(message));
    } finally {
      deciding.current = false;
      setBusy(false);
      setBusyStage('');
    }
  }

  function cancel(): void {
    if (deciding.current) return;
    abortRef.current?.abort();
    onCancel();
  }

  const selectionLength = Array.from(target.text).length;
  const unchanged = candidate !== undefined && candidate.original === candidate.text;

  return (
    <div className="ww-rewrite-layer">
      <div aria-hidden="true" style={{ height: Math.max(0, top - 8) }} />
      <div
        ref={popoverRef}
        className={candidate ? 'ww-rewrite-popover ww-rewrite-popover--review' : 'ww-rewrite-popover'}
        role="dialog"
        aria-label="AI 改写"
        data-testid="ww-rewrite-popover"
        style={{ marginLeft: `clamp(0px, ${left - 8}px, 100% - ${candidate ? 460 : 360}px)` }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation(); // 不冒泡到外层浮层（写作台 Esc 收起）
            cancel();
          }
        }}
      >
        <div className="ww-rewrite-popover__head">
          <span className="ww-rewrite-popover__title">
            <Icon name="wand-sparkles" size={12} />
            <span>{candidate ? 'AI 选区精修 · 修改前后审阅' : 'AI 选区精修'}</span>
          </span>
          <span className="ww-rewrite-popover__meta">
            选区 {target.from}–{target.to} · {selectionLength} 字
          </span>
        </div>
        <div className="ww-rewrite-popover__body">
          {!candidate && (
            <div className="ww-rewrite-selection" data-testid="ww-rewrite-selection">
              <span className="ww-rewrite-selection__label">已选原文</span>
              <p className="ww-rewrite-selection__excerpt">{target.text}</p>
            </div>
          )}
          {candidate ? <>
            <RewriteComparison before={candidate.original} after={candidate.text} />
            {candidate.factGuardWarnings.length > 0 ? (
              <section
                className="ww-rewrite-guard"
                data-testid="ww-rewrite-fact-guard"
                aria-label="事实变化核对提示"
              >
                <div className="ww-rewrite-guard__head">
                  <Icon name="triangle-alert" size={16} />
                  <strong>检测到数字、单位、限定语或引用变化{pendingExternalReview ? '' : '，请逐条人工核对'}</strong>
                </div>
                <ul className="ww-rewrite-guard__list">
                  {candidate.factGuardWarnings.map(warning => <li key={warning}>{warning}</li>)}
                </ul>
                <p className="ww-rewrite-guard__disclaimer">
                  辅助比对提示不代表医学真实性已通过验证；接受改写后母稿将进入待重新审核状态。
                </p>
                {pendingExternalReview ? <p>可保留这些变化交公司外审。</p> : <label className="ww-rewrite-guard__confirm">
                  <input
                    type="checkbox"
                    data-testid="ww-rewrite-fact-check"
                    checked={reviewed}
                    onChange={event => setReviewed(event.target.checked)}
                  />
                  <span>我已核对上述医学事实变化</span>
                </label>}
              </section>
            ) : (
              <p className="ww-rewrite-guard-ok" data-testid="ww-rewrite-fact-ok">
                {unchanged ? '模型返回内容与选段相同。可关闭后调整指令。' : '规则未检出数值、单位、限定语或引文变化（仅为辅助检查，不代表医学真实性已通过验证）。'}
              </p>
            )}
          </> : <input
            ref={inputRef}
            className="ww-rewrite-popover__input"
            data-testid="ww-rewrite-input"
            aria-label="改写指令"
            placeholder="一句话说明怎么改，如：更口语一点（不会直接覆盖正文）"
            value={instruction}
            autoFocus
            disabled={busy}
            onChange={(event) => setInstruction(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit(instruction);
            }}
          />}
          {busyStage ? (
            <p className="ww-rewrite-popover__stage" role="status">{busyStage}</p>
          ) : null}
          {error ? (
            <div className="ww-rewrite-popover__error-box" data-testid="ww-rewrite-error" role="alert">
              <p className="ww-rewrite-popover__error">{error}</p>
              {conflictError && (
                <p className="ww-rewrite-popover__conflict-hint">
                  您当前的本地编辑内容已保留；系统不会用新时间戳自动重放旧候选，请关闭弹窗并重新划选原文核对。
                </p>
              )}
            </div>
          ) : null}
          {!candidate && <div className="ww-rewrite-popover__quickrow">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                className="ww-rewrite-popover__quick"
                data-testid={`ww-rewrite-quick-${chip.id}`}
                disabled={busy}
                onClick={() => void submit(chip.label)}
              >
                {chip.label}
              </button>
            ))}
          </div>}
        </div>
        <div className="ww-rewrite-popover__foot">
          {candidate ? <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void review('reject')}>拒绝</Button>
            <div className="ww-rewrite-popover__foot-right">
              {conflictError && (
                <Button variant="outline" size="sm" data-testid="ww-rewrite-conflict-close" onClick={cancel}>
                  关闭并保留编辑
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                className="ww-btn-accent"
                disabled={busy || unchanged || conflictError || (!pendingExternalReview && !!candidate.factGuardWarnings.length && !reviewed)}
                onClick={() => void review('apply')}
              >
                接受改写
              </Button>
            </div>
          </> : <>
          <Button variant="ghost" size="sm" data-testid="ww-rewrite-cancel" onClick={cancel}>
            {busy ? '中止' : '取消'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="ww-btn-accent"
            data-testid="ww-rewrite-go"
            disabled={busy}
            icon={<Icon name={busy ? 'loader-circle' : 'wand-sparkles'} size={16} className={busy ? 'ww-spin' : undefined} />}
            onClick={() => void submit(instruction)}
          >
            {busy ? '改写中…' : '生成候选'}
          </Button></>}
        </div>
      </div>
    </div>
  );
}
