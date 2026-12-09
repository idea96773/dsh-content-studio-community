import { z } from 'zod';
import { sectorScope, querySpec, type SectorQuery } from './sector-discovery';
const consent = { exclusive: z.literal(true), displayAuthorized: z.literal(true) };
export const selected = sectorScope.extend({ id: z.string().regex(/^[a-f0-9]{64}$/) });
export const sectorSearchCommands = {
  'sector/search': sectorScope.extend({ ...consent, query: querySpec }),
  'sector/answers': selected.extend(consent),
};
export interface SectorItem {
  id: string;
  url: string;
  host: string;
  kind: string;
  title: string;
  summary: string | null;
  question: string | null;
  source: SectorQuery['source'];
  created: string | null;
  published: string | null;
  edited: string | null;
  observed: string;
  period: number;
  votes: number | null;
  comments: number | null;
  hits: string[];
  risk: string[];
}
export interface SectorResults {
  items: SectorItem[];
  excluded: Record<string, number>;
  omittedSamples: { title: string; reason: string }[];
  returned: number;
  pending: boolean;
  expires: number;
}
