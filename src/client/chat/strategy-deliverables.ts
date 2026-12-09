import { z } from 'zod';
import { AccountId } from '@/shared/accounts';
import type {
  ConversationLocationDataLike,
  ConversationMatchLike,
  ConversationMatchResultLike,
  ConversationNodeContextLike,
  ConversationNodeDefinitionLike,
  ToolResultSessionEventLike,
  TurnTailOwnerPropsLike,
} from './deliverables';
import { parseMeta } from './meta';
import { emitStrategySync } from './strategy-sync';

export const STRATEGY_TURN_DATA_KEY = 'studio-strategy';

const STRATEGY_TOOL_NAMES = new Set([
  'studio_strategy_draft',
  'studio_strategy_patch',
  'studio_launch_plan_draft',
  'studio_launch_plan_patch',
]);

const strategyMetaSchema = z.object({
  ok: z.literal(true),
  accountId: AccountId,
  proposalId: z.uuid(),
  contentRevision: z.number().int().positive().optional(),
  summary: z.string().optional(),
  changedFields: z.array(z.string()).optional(),
});

export interface StrategyTurnProposalItem {
  readonly proposalId: string;
  readonly accountId: string;
  readonly toolName: string;
  readonly stage: 'strategy' | 'launch';
  readonly isPatch: boolean;
  readonly contentRevision?: number;
  readonly summary: string;
  readonly changedFields: readonly string[];
}

export interface StrategyDeliverablesState {
  proposals: StrategyTurnProposalItem[];
}

/** 兼容 Harness 0.1.0-rc.7（match.event.event）与 0.2.2-rc.5（match.event 直出事件）。 */
function unwrapMatchEvent(match: ConversationMatchLike): ToolResultSessionEventLike | undefined {
  const raw = match.event as unknown as ToolResultSessionEventLike & { readonly event?: ToolResultSessionEventLike };
  if (raw && typeof raw === 'object' && 'event' in raw && raw.event) return raw.event;
  return raw;
}

function textFromContent(content: readonly unknown[] | undefined): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && typeof block === 'object' && 'text' in block && typeof (block as { text?: unknown }).text === 'string'
      ? (block as { text: string }).text
      : ''))
    .filter(Boolean)
    .join('\n');
}

function cleanUserSummary(rawText: string, fallback: string): string {
  const cleaned = rawText
    .replace(/，?proposalId=[0-9a-f-]{36}/gi, '')
    .replace(/，?contentRevision=\d+/gi, '')
    .replace(/继续修改时使用同一 ID 和当前内容版本。?/g, '')
    .replace(/请在\s*(?:Content Studio「账号策划」|右侧「AI 策划协同」栏|协同面板)[^。]*。?/g, '')
    .trim();
  return cleaned || fallback;
}

function extractRevisionFromText(rawText: string): number | undefined {
  const m = rawText.match(/contentRevision=(\d+)/i) ?? rawText.match(/草案\s*v(\d+)/i);
  if (!m) return undefined;
  const n = Number.parseInt(m[1], 10);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function buildItem(event: ToolResultSessionEventLike | undefined): StrategyTurnProposalItem | null {
  if (!event?.data?.message) return null;
  const toolName = event.data.message.name;
  const parsed = strategyMetaSchema.safeParse(parseMeta(event.data.meta));
  if (!parsed.success) return null;
  const rawText = textFromContent(event.data.message.content);
  const stage: 'strategy' | 'launch' = toolName.includes('launch') ? 'launch' : 'strategy';
  const isPatch = toolName.endsWith('_patch');
  const fallback = stage === 'launch' ? '起步计划与排期草案已更新' : '账号定位与栏目草案已更新';
  return {
    proposalId: parsed.data.proposalId,
    accountId: parsed.data.accountId,
    toolName,
    stage,
    isPatch,
    contentRevision: parsed.data.contentRevision ?? extractRevisionFromText(rawText),
    summary: parsed.data.summary?.trim() || cleanUserSummary(rawText, fallback),
    changedFields: parsed.data.changedFields ?? [],
  };
}

function upsertProposal(
  list: readonly StrategyTurnProposalItem[],
  next: StrategyTurnProposalItem,
): StrategyTurnProposalItem[] {
  const idx = list.findIndex((item) => item.proposalId === next.proposalId);
  if (idx === -1) return [...list, next];
  return [...list.slice(0, idx), next, ...list.slice(idx + 1)];
}

export const strategyDeliverablesDefinition: ConversationNodeDefinitionLike<StrategyDeliverablesState> = {
  kind: 'studio-strategy-deliverables',

  match(event: ToolResultSessionEventLike): ConversationMatchResultLike | null {
    if (event.type !== 'tool/result') return null;
    const name = event.data?.message?.name;
    if (typeof name !== 'string' || !STRATEGY_TOOL_NAMES.has(name)) return null;
    const parsed = strategyMetaSchema.safeParse(parseMeta(event.data.meta));
    if (!parsed.success) {
      emitStrategySync({ phase: 'failed', toolName: name });
      return null;
    }
    emitStrategySync({
      phase: name.endsWith('_patch') ? 'draft_updated' : 'draft_ready',
      toolName: name,
      proposalId: parsed.data.proposalId,
      accountId: parsed.data.accountId,
    });
    const turnId = typeof event.data.turn === 'number' ? String(event.data.turn) : parsed.data.proposalId;
    return { id: turnId, role: 'start' };
  },

  start(_context: ConversationNodeContextLike<StrategyDeliverablesState>, match: ConversationMatchLike): StrategyDeliverablesState {
    const item = buildItem(unwrapMatchEvent(match));
    return { proposals: item ? [item] : [] };
  },

  update(
    context: ConversationNodeContextLike<StrategyDeliverablesState> & { readonly state: StrategyDeliverablesState },
    match: ConversationMatchLike,
  ): StrategyDeliverablesState {
    const item = buildItem(unwrapMatchEvent(match));
    if (!item) return context.state;
    return { proposals: upsertProposal(context.state.proposals, item) };
  },

  buildLocationData(
    context: ConversationNodeContextLike<StrategyDeliverablesState>,
    scope: 'step' | 'turn',
  ): ConversationLocationDataLike | null {
    if (scope !== 'turn') return null;
    const state = context.state;
    if (!state || state.proposals.length === 0) return null;
    const lastMatch = context.matches.length > 0 ? context.matches[context.matches.length - 1] : undefined;
    const turn = lastMatch ? unwrapMatchEvent(lastMatch)?.data?.turn : undefined;
    if (typeof turn !== 'number') return null;
    return { kind: 'turn', turn, key: STRATEGY_TURN_DATA_KEY, value: { proposals: state.proposals } };
  },
};

export function selectStrategyProposals(owner: TurnTailOwnerPropsLike): StrategyTurnProposalItem[] | null {
  const data = owner?.turn?.data?.get?.(STRATEGY_TURN_DATA_KEY) as { proposals?: unknown } | undefined;
  if (!data || typeof data !== 'object') return null;
  const proposals = data.proposals;
  if (!Array.isArray(proposals) || proposals.length === 0) return null;
  return proposals as StrategyTurnProposalItem[];
}
