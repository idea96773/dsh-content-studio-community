import { safeConsole } from '../../shared/logging';
import type { ComponentType } from 'react';
import type { ClientContext, ToolviewOwnerPropsLike, TurnTailComponentPropsLike } from '../lib/context';
import type { WewriteRpc } from '../lib/rpc';
import { LOCALE_NAMESPACE } from '../lib/i18n';
import { registerSlot } from '../lib/slot-register';
import { setCardTranslator } from './card-text';
import { DeliverablesRow } from './deliverables-row';
import { selectWewriteArticles, wewriteDeliverablesDefinition } from './deliverables';
import { PushToolCard, RewriteToolCard } from './edit-tool-cards';
import { RunToolCard } from './run-tool-card';
import { selectStrategyProposals, strategyDeliverablesDefinition } from './strategy-deliverables';
import { StrategyToolCard } from './strategy-tool-card';
import { StrategyTurnTailCard } from './strategy-turn-tail';
import '../styles/chatcard.css';

function warnDegraded(action: string, error: unknown): void {
  safeConsole.warn(`[dsh-wewrite] ${action} 失败，已降级跳过`, error);
}

function runCardAdapter(rpc: WewriteRpc): ComponentType<ToolviewOwnerPropsLike> {
  return function WewriteRunToolview(props: ToolviewOwnerPropsLike) {
    return <RunToolCard block={props.block} rpc={rpc} t={props.t} />;
  };
}

function rewriteCardAdapter(): ComponentType<ToolviewOwnerPropsLike> {
  return function WewriteRewriteToolview(props: ToolviewOwnerPropsLike) {
    return <RewriteToolCard block={props.block} t={props.t} />;
  };
}

function pushCardAdapter(): ComponentType<ToolviewOwnerPropsLike> {
  return function WewritePushToolview(props: ToolviewOwnerPropsLike) {
    return <PushToolCard block={props.block} t={props.t} />;
  };
}

function strategyCardAdapter(): ComponentType<ToolviewOwnerPropsLike> {
  return function StudioStrategyToolview(props: ToolviewOwnerPropsLike) {
    return <StrategyToolCard block={props.block} />;
  };
}

export function registerChat(ctx: ClientContext, rpc: WewriteRpc): void {
  try {
    setCardTranslator(ctx.locale.bind(LOCALE_NAMESPACE));
  } catch {
    /* bind 失败 → cardT 回退 zh 词典原文 */
  }

  const disposers: Array<() => void> = [];
  const safeRegister = (label: string, register: () => () => void): void => {
    try {
      const dispose = register();
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (error) {
      warnDegraded(label, error);
    }
  };

  safeRegister('slots.register（tool.call.toolview wewrite_run）', () =>
    registerSlot(ctx, 'tool.call.toolview', () =>
      ctx.slots.register({ name: 'tool.call.toolview', key: 'wewrite_run' }, runCardAdapter(rpc)),
    ),
  );
  safeRegister('slots.register（tool.call.toolview wewrite_rewrite）', () =>
    registerSlot(ctx, 'tool.call.toolview', () =>
      ctx.slots.register({ name: 'tool.call.toolview', key: 'wewrite_rewrite' }, rewriteCardAdapter()),
    ),
  );
  safeRegister('slots.register（tool.call.toolview wewrite_push_draft）', () =>
    registerSlot(ctx, 'tool.call.toolview', () =>
      ctx.slots.register({ name: 'tool.call.toolview', key: 'wewrite_push_draft' }, pushCardAdapter()),
    ),
  );
  for (const key of ['studio_strategy_draft', 'studio_strategy_patch', 'studio_launch_plan_draft', 'studio_launch_plan_patch']) {
    safeRegister(`slots.register（tool.call.toolview ${key}）`, () =>
      registerSlot(ctx, 'tool.call.toolview', () =>
        ctx.slots.register({ name: 'tool.call.toolview', key }, strategyCardAdapter()),
      ),
    );
  }

  try {
    ctx.inject?.(['conversationEvents'], function wewriteDeliverablesRegister(subCtx: ClientContext) {
      const registry = subCtx.conversationEvents;
      if (!registry) return;
      const disposeArticles = registry.register(wewriteDeliverablesDefinition);
      const disposeStrategy = registry.register(strategyDeliverablesDefinition);
      subCtx.effect(() => () => {
        disposeStrategy?.();
        disposeArticles?.();
      }, 'wewrite-deliverables');
    });
  } catch (error) {
    warnDegraded('ctx.inject（conversationEvents）', error);
  }

  // Harness 0.2.2+ 对话事件注册位于 uiConversation.events（动态探测，低版本自动休眠）
  try {
    ctx.inject?.(['uiConversation'], function wewriteUiConversationRegister(subCtx: ClientContext) {
      const uiConv = (subCtx as ClientContext & {
        readonly uiConversation?: { readonly events?: { register(def: unknown): () => void } };
      }).uiConversation;
      if (!uiConv?.events || typeof uiConv.events.register !== 'function') return;
      const disposeStrategy = uiConv.events.register(strategyDeliverablesDefinition);
      subCtx.effect(() => () => {
        disposeStrategy?.();
      }, 'wewrite-ui-conversation-strategy');
    });
  } catch (error) {
    warnDegraded('ctx.inject（uiConversation）', error);
  }

  safeRegister('slots.register（conversation.chat.turnTail articles）', () =>
    registerSlot(ctx, 'conversation.chat.turnTail', () =>
      ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'wewrite', select: selectWewriteArticles as (owner: unknown) => unknown, priority: 100 },
        DeliverablesRow as ComponentType<TurnTailComponentPropsLike>,
      ),
    ),
  );

  safeRegister('slots.register（conversation.chat.turnTail strategy）', () =>
    registerSlot(ctx, 'conversation.chat.turnTail', () =>
      ctx.slots.register(
        { name: 'conversation.chat.turnTail', id: 'wewrite-strategy', select: selectStrategyProposals as (owner: unknown) => unknown, priority: 95 },
        StrategyTurnTailCard as ComponentType<TurnTailComponentPropsLike>,
      ),
    ),
  );

  if (disposers.length > 0) {
    ctx.effect(
      () => () => {
        disposers.forEach((dispose) => dispose());
      },
      'wewrite-chat',
    );
  }
}
