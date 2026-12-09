import { Icon } from '../components/Icon';
import {
  hasPlanningSidebar,
  isOverlayAvailable,
  openOverlayWithStrategy,
  openPlanningSidebar,
} from './overlay-bridge';
import { selectStrategyProposals, type StrategyTurnProposalItem } from './strategy-deliverables';
import type { TurnTailOwnerPropsLike } from './deliverables';

export interface StrategyTurnTailProps {
  readonly matched?: readonly StrategyTurnProposalItem[];
  readonly turn?: TurnTailOwnerPropsLike['turn'];
}

/**
 * 固定展示在每轮对话底部的策划草案成果卡（挂载于 conversation.chat.turnTail）：
 * 同时兼容 0.1.0-rc.7（chain matched）与 0.2.2-rc.5（list owner.turn.data）。
 * 即使 Harness 默认折叠了工具过程栏，用户仍可在回复下方第一时间看到待确认草案并一键核对。
 */
export function StrategyTurnTailCard({ matched, turn }: StrategyTurnTailProps) {
  const items = matched ?? (turn ? selectStrategyProposals({ turn, seq: 0 }) : null);
  if (!items || items.length === 0) return null;
  const canSidebar = hasPlanningSidebar();
  const canOverlay = isOverlayAvailable();

  return (
    <div className="ww-chatcard ww-chatcard--tail ww-strategy-tail" data-testid="ww-strategy-turn-tail">
      <div className="ww-chatcard__tailhead">
        <Icon name="sparkles" size={12} />
        <span className="ww-chatcard__kind">AI 策划草案成果（尚未写入正式数据）</span>
      </div>
      <ul className="ww-strategy-tail__list">
        {items.map((item) => {
          const stageLabel = item.stage === 'launch' ? '起号计划与排期' : '定位与栏目';
          const statusLabel = item.isPatch
            ? `已局部更新${item.contentRevision ? ` v${item.contentRevision}` : ''}`
            : `草案已生成${item.contentRevision ? ` v${item.contentRevision}` : ''}`;
          return (
            <li key={item.proposalId} className="ww-strategy-tail__item">
              <div className="ww-strategy-tail__head">
                <span className="ww-chatcard__chip ww-chatcard__chip--ok">{statusLabel}</span>
                <span className="ww-chatcard__chip">{stageLabel}</span>
                <span className="ww-chatcard__chip">等待人工确认</span>
              </div>
              <p className="ww-strategy-tail__summary">{item.summary}</p>
              {item.changedFields.length > 0 && (
                <div className="ww-strategy-tail__changes">
                  {item.changedFields.slice(0, 4).map((field) => (
                    <span key={field} className="ww-chatcard__chip">{field}</span>
                  ))}
                </div>
              )}
              {(canSidebar || canOverlay) && (
                <div className="ww-strategy-tail__actions">
                  {canSidebar && (
                    <button
                      type="button"
                      className="ww-chatcard__action ww-chatcard__action--primary"
                      data-testid="ww-strategy-tail-sidebar"
                      onClick={() => openPlanningSidebar({
                        accountId: item.accountId,
                        proposalId: item.proposalId,
                        stage: item.stage,
                      })}
                    >
                      在右侧并排核对
                    </button>
                  )}
                  {canOverlay && (
                    <button
                      type="button"
                      className={canSidebar ? 'ww-chatcard__action' : 'ww-chatcard__action ww-chatcard__action--primary'}
                      data-testid="ww-strategy-tail-workbench"
                      onClick={() => openOverlayWithStrategy({
                        accountId: item.accountId,
                        proposalId: item.proposalId,
                        stage: item.stage,
                      })}
                    >
                      打开账号策划核对并确认
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
