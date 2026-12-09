import { useEffect } from 'react';
import { z } from 'zod';
import { AccountId } from '@/shared/accounts';
import type { ContentBlockLike, ToolCallBlockLike, ToolResultNodeLike } from '../lib/context';
import {
  hasPlanningSidebar,
  isOverlayAvailable,
  openOverlayWithStrategy,
  openPlanningSidebar,
} from './overlay-bridge';
import { emitStrategySync } from './strategy-sync';

const reviewTarget = z.object({ ok: z.literal(true), accountId: AccountId, proposalId: z.uuid() });

function isSettled(block: ToolCallBlockLike): block is ToolResultNodeLike {
  return 'kind' in block && block.kind === 'tool-result';
}

function textFromBlocks(blocks: readonly ContentBlockLike[] | undefined): string {
  if (!blocks) return '';
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

function friendlyDigest(raw: string): string {
  return raw
    .replace(/，?proposalId=[0-9a-f-]{36}/gi, '')
    .replace(/，?contentRevision=(\d+)/gi, '（草案 v$1）')
    .replace(/继续修改时使用同一 ID 和当前内容版本。?/g, '')
    .trim();
}

function titleForTool(toolName: string | undefined): string {
  switch (toolName) {
    case 'studio_launch_plan_draft':
      return '起步计划与排期草案';
    case 'studio_launch_plan_patch':
      return '起号计划局部修改草案';
    case 'studio_strategy_patch':
      return '定位与栏目局部修改草案';
    default:
      return '账号策划草案';
  }
}

export function StrategyToolCard({ block }: { readonly block: ToolCallBlockLike }) {
  const settled = isSettled(block);
  const toolName = settled ? block.call?.name : block.name;
  const title = titleForTool(toolName);
  const rawText = settled
    ? textFromBlocks(block.resultView?.content) || textFromBlocks(block.content)
    : '正在按当前工作账号上下文校验并生成结构化策划草案…';
  const text = settled ? friendlyDigest(rawText) || rawText : rawText;
  const meta = settled && typeof block.meta === 'object' && block.meta !== null ? block.meta : undefined;
  const failed = settled && (block.isError || (meta && 'ok' in meta && meta.ok === false));
  const target = reviewTarget.safeParse(meta);
  const stage = toolName?.includes('launch') ? 'launch' : 'strategy';

  useEffect(() => {
    if (!settled) {
      emitStrategySync({ phase: 'executing', toolName });
      return;
    }
    if (failed) {
      emitStrategySync({ phase: 'failed', toolName, message: text });
      return;
    }
    if (target.success) {
      emitStrategySync({
        phase: toolName?.endsWith('_patch') ? 'draft_updated' : 'draft_ready',
        toolName,
        accountId: target.data.accountId,
        proposalId: target.data.proposalId,
      });
    }
  }, [settled, failed, toolName, target.success, target.success ? target.data.proposalId : '', text]);

  const statusBadge = !settled
    ? '正在执行'
    : failed
      ? '执行失败'
      : toolName?.endsWith('_patch')
        ? '已更新草案 · 待确认'
        : '草案已生成 · 待确认';

  return (
    <article className={`ww-chatcard ww-chatcard--edit${failed ? ' ww-chatcard--failed' : ''}`}>
      <header className="ww-chatcard__head">
        <span className="ww-chatcard__kind">AI 策划助手</span>
        <span className="ww-chatcard__title">{title}</span>
        <span className={`ww-chatcard__chip${!failed && settled ? ' ww-chatcard__chip--ok' : ''}`}>{statusBadge}</span>
      </header>
      <div className="ww-chatcard__body">
        <p className="ww-chatcard__digest">{text}</p>
        {settled && !failed && target.success && (hasPlanningSidebar() || isOverlayAvailable()) && (
          <div className="ww-chatcard__actions">
            {hasPlanningSidebar() && (
              <button
                type="button"
                className="ww-chatcard__action ww-chatcard__action--primary"
                onClick={() => openPlanningSidebar({ accountId: target.data.accountId, proposalId: target.data.proposalId, stage })}
              >
                在右侧并排核对
              </button>
            )}
            {isOverlayAvailable() && (
              <button
                type="button"
                className="ww-chatcard__action"
                onClick={() => openOverlayWithStrategy({ accountId: target.data.accountId, proposalId: target.data.proposalId })}
              >
                打开账号策划核对并确认
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
