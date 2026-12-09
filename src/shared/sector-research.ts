import { z } from 'zod';
import { selected } from './sector-results';
export const sectorReviewCommands = {
  'sector/checkLink': selected,
  'sector/addTopic': selected.extend({
    title: z.string().trim().min(1).max(160),
    citationAuthorized: z.literal(true),
    read: z.boolean(),
    worth: z.literal(true),
    medical: z.boolean(),
  }),
};
export interface LinkReview {
  status: string;
  url: string | null;
}
