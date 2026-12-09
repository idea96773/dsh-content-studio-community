import type { ArticleListItem } from './contract';
import { AccountId } from './accounts';
import { z } from 'zod';

export const progressScope = z.strictObject({account_id:AccountId});
export interface ArticleProgress {
  article:ArticleListItem;
  versionNumber:number;
  hasBody:boolean;
  layoutRevision:number;
  layoutCurrent:boolean;
  draftReceived:boolean;
  visuals:{started:boolean; readySlots:number; totalSlots:number; skippedSlots:number; coverReady:boolean; stale:boolean};
  distribution:{preparedChannels:number; exportedChannels:number; staleChannels:number};
}
