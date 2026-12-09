import { z } from 'zod';
import { sectorScope, sorts, sources, windowSchema } from './sector-discovery';
const terms = z.array(z.string().trim().min(1).max(80)).max(40);
export const profileSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  core: terms.min(1),
  longTail: terms,
  aliases: terms,
  exclude: terms,
  risk: terms,
  source: z.enum(sources),
  days: windowSchema,
  sort: z.enum(sorts),
  budget: z.number().int().min(0).max(100),
});
export type SectorProfile = z.infer<typeof profileSchema>;
export const profileRecord = z.strictObject({
  revision: z.number().int().positive(),
  profile: profileSchema,
});
export const profileCommands = {
  'sector/profile': sectorScope,
  'sector/saveProfile': sectorScope.extend({
    revision: z.number().int().nonnegative(),
    profile: profileSchema,
  }),
};
export const templates: Record<'medical' | 'ai', SectorProfile> = {
  medical: {
    name: '阅读与出版',
    core: ['读书笔记', '出版'],
    longTail: ['独立书店','阅读习惯'],
    aliases: ['书评','新书推荐'],
    risk: ['盗版'],
    exclude: ['招商'],
    source: 'global_search',
    days: 7,
    sort: 'relevance',
    budget: 5,
  },
  ai: {
    name: 'AI科技与智能体',
    core: ['AI Agent', 'Codex', 'DeepSeek'],
    longTail: ['MCP', 'AI视频生成'],
    aliases: ['智能体', '人工智能'],
    risk: ['保证收益'],
    exclude: ['招聘'],
    source: 'zhihu_search',
    days: 0,
    sort: 'votes',
    budget: 5,
  },
};
export type ProfileView = { revision: number; profile: SectorProfile | null };
