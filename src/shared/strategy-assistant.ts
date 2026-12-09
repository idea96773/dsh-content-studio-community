import { z } from 'zod';
import { AccountId } from './accounts';
import { launchPlan } from './launch-plan';
import { validStrategy } from './strategy';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const link = z.union([id, z.literal('')]);
// IDs minted by Harness or explicitly named by its native Session API.
export const nativeSessionId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);

export const planningStageSchema = z.enum(['strategy', 'launch', 'schedule']);
export type PlanningStage = z.infer<typeof planningStageSchema>;

export const proposalScheduleItemSchema = z.strictObject({
  articleId: id,
  title: z.string().max(3000),
  date: z.iso.date(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  axisId: link,
  columnId: link,
  stage: z.string().max(3000),
});
export type ProposalScheduleItem = z.infer<typeof proposalScheduleItemSchema>;

export const proposalAppliedStepsSchema = z.strictObject({
  strategyRevision: z.number().int().positive().nullable(),
  launchPlanId: id.nullable(),
  launchPlanRevision: z.number().int().positive().nullable(),
  launchConfirmed: z.boolean(),
  calendarImportedCount: z.number().int().nonnegative().nullable(),
  lastError: z.string().max(500).nullable(),
});
export type ProposalAppliedSteps = z.infer<typeof proposalAppliedStepsSchema>;

export const strategyProposalSchema = z.strictObject({
  id: z.uuid(),
  account_id: AccountId,
  sessionId: nativeSessionId.optional(),
  contentRevision: z.number().int().positive().default(1),
  accountName: z.string().min(1).max(120),
  status: z.enum(['pending', 'partial', 'applied', 'cancelled']),
  expectedStrategyRevision: z.number().int().nonnegative(),
  expectedLaunchRevision: z.number().int().nonnegative(),
  summary: z.string().trim().max(3000),
  changeReason: z.string().trim().max(1000).optional(),
  changedFields: z.array(z.string().max(200)).max(80).optional(),
  strategy: validStrategy.nullable(),
  launchPlan: launchPlan.nullable(),
  schedulePreview: z.array(proposalScheduleItemSchema).max(180),
  appliedSteps: proposalAppliedStepsSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export type StrategyProposal = z.infer<typeof strategyProposalSchema>;

export interface StrategyBoundSessionInfo {
  sessionId: string;
  label: string;
  boundAt: string;
  lastActiveAt: string;
  stage: PlanningStage;
  available: boolean;
  pendingProposalCount: number;
}

export interface StrategyAssistantOverview {
  boundSessionIds?: string[];
  boundSessions?: StrategyBoundSessionInfo[];
  lastStage?: PlanningStage;
  lastSessionId?: string | null;
  launchStatus?: 'none' | 'draft' | 'confirmed' | 'archived';
  calendarCount?: number;
  agentToolsEnabled: boolean;
  accountId: string;
  accountName: string;
  accountTrack: string;
  strategyRevision: number;
  launchRevision: number;
  proposals: StrategyProposal[];
}

export interface StrategyProposalApplyResult {
  proposal: StrategyProposal;
  appliedStrategyRevision: number | null;
  appliedLaunchPlanRevision: number | null;
  launchConfirmed: boolean;
  calendarImportedCount: number | null;
}

const scope = z.strictObject({ account_id: AccountId });
const sessionScope = scope.extend({
  sessionId: nativeSessionId,
  label: z.string().trim().max(120).optional(),
  stage: planningStageSchema.optional(),
});

export interface StrategySessionStatus {
  /** Display name from the local account directory when this session belongs to another account. */
  otherAccountName?: string;
  sessionId: string;
  status: 'unbound' | 'bound' | 'other-account' | 'unavailable';
  agentToolsEnabled: boolean;
}

export interface StrategyChatStatus extends StrategySessionStatus {
  accountId: string | null;
  accountName: string | null;
  pendingCount: number;
}

export const strategyAssistantCommands = {
  'strategy/assistant/chat-status': z.strictObject({ sessionId: nativeSessionId }),
  'strategy/assistant/session-status': scope.extend({ sessionId: nativeSessionId }),
  'strategy/assistant/bind-session': sessionScope,
  'strategy/assistant/task-state': scope.extend({
    stage: planningStageSchema.optional(),
    sessionId: nativeSessionId.nullable().optional(),
    label: z.string().trim().max(120).optional(),
  }),
  'strategy/assistant/list': scope,
  'strategy/assistant/apply': scope.extend({
    proposalId: z.uuid(),
    confirm: z.literal(true),
    contentRevision: z.number().int().positive(),
    applyStrategy: z.boolean().optional(),
    applyLaunchPlan: z.boolean().optional(),
    reassociateTemplateVersion: z.string().min(1).max(100).optional(),
    confirmLaunchPlan: z.boolean().optional(),
    importCalendar: z.boolean().optional(),
  }),
  'strategy/assistant/cancel': scope.extend({
    proposalId: z.uuid(),
  }),
};

export type StrategyAssistantCommand = keyof typeof strategyAssistantCommands;
export type StrategyAssistantApplyInput = z.infer<(typeof strategyAssistantCommands)['strategy/assistant/apply']>;
