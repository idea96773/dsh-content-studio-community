import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  LAST30DAYS_PLATFORM_LABELS,
  LAST30DAYS_PLATFORMS,
  last30DaysCommands,
  last30DaysDiagnoseSchema,
  last30DaysRunSchema,
  type Last30DaysCluster,
  type Last30DaysCommand,
  type Last30DaysDepth,
  type Last30DaysDiagnose,
  type Last30DaysItem,
  type Last30DaysOverview,
  type Last30DaysPlatform,
  type Last30DaysPlatformStatus,
  type Last30DaysRun,
  type Last30DaysSearchResult,
} from '../shared/last30days';
import { unzipSync } from 'fflate';
import skill from './skill-assets/last30days-cn.json';
import { assertBusinessData } from './credential-write-guard';
import type { StorageDomainHandle, StorageDomainService } from './platform';
import { redactLogText } from './redaction';
import { WewriteServiceError } from './service-errors';

export const last30DaysSpec = {
  name: 'dsh_studio_last30days',
  version: 1,
  tables: {
    runs: { valueSchema: last30DaysRunSchema },
  },
} as const;

export type Last30DaysExec = (
  scriptPath: string,
  args: readonly string[],
  signal: AbortSignal,
  account?: string,
) => Promise<{ stdout: string; stderr: string }>;

export interface Last30DaysAccess {
  active(account: string): void;
  lock<T>(fn: () => Promise<T>): Promise<T>;
  execScript?: Last30DaysExec;
  resolveScript?: () => string | null;
  now?: () => Date;
}

const MAX_RUNS_PER_ACCOUNT = 12;
const SCRIPT_TIMEOUT_MS = 95_000;
const SCRIPT_MAX_BUFFER = 8 * 1024 * 1024;
const PLATFORM_SET = new Set<string>(LAST30DAYS_PLATFORMS);

function isSafeRegularPythonFile(candidate: string): boolean {
  if (!candidate || !path.isAbsolute(candidate) || !candidate.toLowerCase().endsWith('.py')) return false;
  try {
    if (!existsSync(candidate)) return false;
    const stat = lstatSync(candidate);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

export function resolveLocalLast30DaysScript(): string | null {
  const override = process.env.LAST30DAYS_SKILL_PATH?.trim();
  if (override) {
    return isSafeRegularPythonFile(override) ? override : null;
  }
  const home = homedir();
  const agentsHome = process.env.DSH_AGENTS_HOME?.trim();
  const sharedSkills = path.join(agentsHome && path.isAbsolute(agentsHome) ? agentsHome : path.join(home, '.agents'), 'skills');
  const hostRoot = process.env.DSH_HOME?.trim() || path.join(home, '.dsh');
  const skillDirs = [sharedSkills];
  if (path.isAbsolute(hostRoot)) skillDirs.push(path.join(hostRoot, 'skills'));
  const candidates = [
    ...skillDirs.flatMap(dir => ['last30days-cn','last30days-skill-cn','last30days-skill-cn-main']
      .map(name => path.join(dir,name,'scripts','last30days.py'))),
    path.join(home, '.claude', 'skills', 'last30days-cn', 'scripts', 'last30days.py'),
    path.join(home, '.codex', 'skills', 'last30days-cn', 'scripts', 'last30days.py'),
  ];
  for (const file of candidates) {
    if (isSafeRegularPythonFile(file)) return file;
  }
  return null;
}

// The packaged subset contains the pinned MIT Python runtime, skill description and license.
export async function installLocalLast30DaysSkill() {
  if (resolveLocalLast30DaysScript()) return;
  if (process.env.LAST30DAYS_SKILL_PATH?.trim()) throw Error('指定的 Skill 路径无效，请先修正或移除路径覆盖。');
  const home = process.env.DSH_HOME || path.join(homedir(), '.dsh');
  if (!path.isAbsolute(home)) throw Error('Harness 主目录路径无效');
  const skills = path.join(home, 'skills');
  await mkdir(skills, { recursive: true });
  if (lstatSync(skills).isSymbolicLink()) throw Error('当前 Skills 目录是链接，请在宿主中确认安装位置。');
  const target = path.join(skills, 'last30days-cn');
  if (existsSync(target)) throw Error('安装目录已有文件，请保留原目录并核对 Skill 入口。');
  const bytes = Buffer.from(skill.archive, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== skill.sha256) throw Error('内置 Skill 校验失败');
  const stage = await mkdtemp(path.join(skills, '.last30days-'));
  try {
    for (const [name, contents] of Object.entries(unzipSync(bytes))) {
      if (!/^(?:LICENSE|SKILL\.md|scripts\/last30days\.py|scripts\/lib\/[a-z_0-9]+\.py)$/.test(name)) throw Error('Skill 文件清单无效');
      const filename = path.join(stage, name);
      await mkdir(path.dirname(filename), {recursive:true});
      await writeFile(filename, contents, {flag:'wx'});
    }
    await rename(stage, target);
  } finally {
    await rm(stage, {recursive:true, force:true});
  }
}

async function defaultExecScript(
  scriptPath: string,
  args: readonly string[],
  signal: AbortSignal,
  account = 'diagnose',
): Promise<{ stdout: string; stderr: string }> {
  const work = await mkdtemp(path.join(tmpdir(), 'studio-last30days-'));
  const pythonBin = process.env.DSH_STUDIO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const cache = path.join(process.env.DSH_HOME || path.join(homedir(), '.cache', 'dsh-content-studio'), 'last30days-cache',account);
  try {
    return await new Promise<{stdout:string;stderr:string}>((resolve, reject) => {
      execFile(
        pythonBin,
        [scriptPath, ...args],
        {
          cwd: work,
          env: {
            PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, TEMP:tmpdir(), TMP:tmpdir(),
            HOME:work, USERPROFILE:work, LAST30DAYS_CN_CONFIG_DIR:work, LAST30DAYS_OUTPUT_DIR:work,
            LAST30DAYS_CACHE_DIR:cache, LAST30DAYS_DISABLE_BROWSER:'1',
            // The cn adapter strips trailing slashes. An empty base skips the local signed-in XHS bridge.
            XIAOHONGSHU_API_BASE:'/',
            PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
          },
          timeout: SCRIPT_TIMEOUT_MS,
          maxBuffer: SCRIPT_MAX_BUFFER,
          signal,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            reject(new Error(signal.aborted ? '请求已取消' : error.killed ? '本机 Skill 执行超时或输出超限' : error.code === 'ENOENT' ? '找不到 Python 解释器，请安装 Python 3.10 或更高版本并重新启动 Harness。' : /ModuleNotFoundError/.test(String(stderr)) ? 'Skill 缺少 Python 模块，请检查解释器与已安装的中文 Skill 版本。' : 'Python 执行失败，请检查中文 Skill 版本或解释器。'));
            return;
          }
          resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        },
      );
    });
  } finally {
    await rm(work,{recursive:true,force:true});
  }
}

function extractFirstJsonObject(raw: string): unknown {
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new WewriteServiceError('last30days-parse-error', 'last30days-skill 未返回可解析的 JSON 结果');
  }
  return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
}

function formatEngagement(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const e = raw as Record<string, unknown>;
  const parts: string[] = [];
  const push = (label: string, key: string) => {
    const v = e[key];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      parts.push(`${label} ${v >= 10000 ? `${(v / 10000).toFixed(1)}w` : Math.round(v)}`);
    }
  };
  push('赞', 'likes');
  push('评', 'comments');
  push('转', 'reposts');
  push('藏', 'collects');
  push('播', 'views');
  return parts.slice(0, 3).join(' · ');
}

function cleanText(value: unknown, maxLen: number): string {
  return String(value ?? '')
    .replace(/&ensp;|&emsp;|&nbsp;/gi, ' ')
    .replace(/&middot;|&#0*183;/gi, '·')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function safePublicHttpUrl(value: unknown): string {
  const s = String(value ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString().slice(0, 2000);
  } catch {
    /* ignore invalid urls */
  }
  return '';
}

export function parseLast30DaysDiagnose(
  rawJson: string,
  scriptPath: string,
  checkedAt: string,
): Last30DaysDiagnose {
  const parsed = extractFirstJsonObject(rawJson) as Record<string, unknown>;
  const rawSummary = (parsed.summary && typeof parsed.summary === 'object' ? parsed.summary : {}) as Record<string, unknown>;
  const rawSources = Array.isArray(parsed.sources) ? parsed.sources : [];
  if (!Array.isArray(parsed.sources) || !parsed.summary) throw Error('当前脚本未返回兼容的中文 Skill 诊断格式。');
  const sources = rawSources.slice(0, 12).map((entry) => {
    const row = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const rawStatus = String(row.status ?? 'warn');
    const status = rawStatus === 'ok' || rawStatus === 'error' ? rawStatus : 'warn';
    return {
      source: cleanText(row.source || 'unknown', 40) || 'unknown',
      label: cleanText(row.label || row.source || '未知平台', 40) || '未知平台',
      status: status as 'ok' | 'warn' | 'error',
      available: Boolean(row.available),
      reason: cleanText(row.reason, 400),
      fix: cleanText(row.fix, 400),
    };
  });
  const notes = Array.isArray(parsed.notes)
    ? parsed.notes.map((n) => cleanText(n, 400)).filter(Boolean).slice(0, 8)
    : [];
  return last30DaysDiagnoseSchema.parse({
    installed: true,
    scriptPath,
    summary: {
      ok: Number.isFinite(Number(rawSummary.ok)) ? Math.max(0, Math.round(Number(rawSummary.ok))) : sources.filter((s) => s.status === 'ok').length,
      warn: Number.isFinite(Number(rawSummary.warn)) ? Math.max(0, Math.round(Number(rawSummary.warn))) : sources.filter((s) => s.status === 'warn').length,
      error: Number.isFinite(Number(rawSummary.error)) ? Math.max(0, Math.round(Number(rawSummary.error))) : sources.filter((s) => s.status === 'error').length,
    },
    sources,
    notes,
    checkedAt,
    error: null,
  });
}

export function parseLast30DaysReport(
  rawJson: string,
  meta: {
    accountId: string;
    topic: string;
    depth: Last30DaysDepth;
    selectedPlatforms: Last30DaysPlatform[];
    elapsedMs: number;
    nowIso: string;
  },
): Last30DaysRun {
  const parsed = extractFirstJsonObject(rawJson) as Record<string, unknown>;
  const range = (parsed.range && typeof parsed.range === 'object' ? parsed.range : {}) as Record<string, unknown>;
  const items: Last30DaysItem[] = [];
  const platformStatuses: Last30DaysPlatformStatus[] = [];

  for (const platform of meta.selectedPlatforms) {
    const label = LAST30DAYS_PLATFORM_LABELS[platform];
    if (!Array.isArray(parsed[platform])) throw new WewriteServiceError('last30days-parse-error','本机 Skill 报告缺少所选平台的结果字段');
    const rows = parsed[platform] as unknown[];
    const errRaw = parsed[`${platform}_error`];
    const error = typeof errRaw === 'string' && errRaw.trim() ? redactLogText(errRaw).slice(0, 300) : null;
    const start = items.length;
    for (let i = 0; i < rows.length && items.length < 160; i += 1) {
      const row = (rows[i] && typeof rows[i] === 'object' ? rows[i] : {}) as Record<string, unknown>;
      const title = cleanText(row.title || row.text || row.question || row.desc, 400);
      if (!title) continue;
      const snippet = cleanText(row.desc || row.description || row.snippet || row.excerpt || row.summary || row.text || '', 800);
      const author = cleanText(
        row.author_name || row.author_handle || row.author || row.account_name || row.channel_name || row.source_name || '',
        120,
      );
      const dateStr = cleanText(row.date || row.published_at || '', 40);
      const scoreRaw = Number(row.score ?? 0);
      const score = Number.isFinite(scoreRaw) ? Math.min(1000, Math.max(0, Math.round(scoreRaw))) : 0;
      items.push({
        id: cleanText(row.id || `${platform}_${i + 1}`, 200) || `${platform}_${i + 1}`,
        platform,
        platformLabel: label,
        title,
        snippet: snippet === title ? '' : snippet,
        url: safePublicHttpUrl(row.url),
        author,
        date: dateStr || null,
        score,
        engagementText: formatEngagement(row.engagement),
        whyRelevant: cleanText(row.why_relevant, 300),
      });
    }
    platformStatuses.push({platform,label,itemCount:items.length-start,error});
  }

  items.sort((a, b) => b.score - a.score);

  const rawClusters = Array.isArray(parsed.clusters) ? parsed.clusters : [];
  const clusters: Last30DaysCluster[] = rawClusters
    .slice(0, 12)
    .map((entry) => {
      const c = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      const title = cleanText(c.title || c.topic || c.label || c.headline, 300);
      if (!title) return null;
      const plats = Array.isArray(c.platforms)
        ? c.platforms.map((p) => String(p)).filter((p): p is Last30DaysPlatform => PLATFORM_SET.has(p))
        : [];
      const urls = Array.isArray(c.urls || c.sample_urls)
        ? ((c.urls || c.sample_urls) as unknown[]).map(safePublicHttpUrl).filter(Boolean).slice(0, 5)
        : [];
      const countRaw = Number(c.count ?? c.item_count ?? plats.length);
      return {
        title,
        platforms: plats,
        count: Number.isFinite(countRaw) ? Math.max(0, Math.round(countRaw)) : plats.length,
        summary: cleanText(c.summary || c.description || '', 600),
        sampleUrls: urls,
      };
    })
    .filter((c): c is Last30DaysCluster => c !== null);

  return last30DaysRunSchema.parse({
    runId: `l30_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
    account_id: meta.accountId,
    topic: meta.topic,
    depth: meta.depth,
    selectedPlatforms: meta.selectedPlatforms,
    rangeFrom: cleanText(range.from, 40),
    rangeTo: cleanText(range.to, 40),
    generatedAt: cleanText(parsed.generated_at, 60) || meta.nowIso,
    fromCache: Boolean(parsed.from_cache),
    elapsedMs: Math.max(0, Math.round(meta.elapsedMs)),
    clusters,
    items,
    platformStatuses,
  });
}

export class Last30DaysService {
  private domain?: Promise<StorageDomainHandle>;
  private cachedDiagnose: Last30DaysDiagnose | null = null;
  constructor(
    private readonly domains: StorageDomainService,
    private readonly access: Last30DaysAccess,
  ) {}

  private open() {
    this.domain ??= this.domains.open(last30DaysSpec).catch((error: unknown) => {
      this.domain = undefined;
      throw error;
    });
    return this.domain;
  }

  private nowIso(): string {
    return (this.access.now ? this.access.now() : new Date()).toISOString();
  }

  private resolveScript(): string | null {
    return this.access.resolveScript ? this.access.resolveScript() : resolveLocalLast30DaysScript();
  }

  private execScript(scriptPath: string, args: readonly string[], signal: AbortSignal, account?:string) {
    return (this.access.execScript ?? defaultExecScript)(scriptPath, args, signal, account);
  }

  private async listRuns(accountId: string): Promise<Last30DaysRun[]> {
    const table = (await this.open()).table('runs');
    const prefix = `${accountId}.`;
    const list: Last30DaysRun[] = [];
    for (const [key, value] of table.entries()) {
      if (!key.startsWith(prefix)) continue;
      const parsed = last30DaysRunSchema.safeParse(value);
      if (parsed.success && parsed.data.account_id === accountId) {
        list.push(parsed.data);
      }
    }
    return list.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
  }

  private async runDiagnose(signal: AbortSignal): Promise<Last30DaysDiagnose> {
    const checkedAt = this.nowIso();
    const scriptPath = this.resolveScript();
    if (!scriptPath) {
      const missing: Last30DaysDiagnose = {
        installed: false,
        scriptPath: null,
        summary: { ok: 0, warn: 0, error: 0 },
        sources: [],
        notes: [
          '本机未找到可选的中文热点工具 last30days-cn。文章创作和排版可继续使用。',
          '安装 last30days-cn 或通过环境变量 LAST30DAYS_SKILL_PATH 指定本机脚本后即可直接启用近 30 天中文多平台研判。',
        ],
        checkedAt,
        error: process.env.LAST30DAYS_SKILL_PATH?.trim() ? '指定的 Skill 路径无效或脚本不存在。' : null,
      };
      this.cachedDiagnose = missing;
      return missing;
    }
    try {
      const { stdout } = await this.execScript(scriptPath, ['--diagnose', '--emit', 'json'], signal);
      const diag = parseLast30DaysDiagnose(stdout, scriptPath, checkedAt);
      this.cachedDiagnose = diag;
      return diag;
    } catch (error) {
      const msg = redactLogText(error instanceof Error ? error.message : String(error)).slice(0, 400);
      const failed: Last30DaysDiagnose = {
        installed: true,
        scriptPath,
        summary: { ok: 0, warn: 0, error: 1 },
        sources: [],
        notes: ['last30days-cn 环境诊断执行失败，请检查本机 Python 环境或脚本依赖。'],
        checkedAt,
        error: msg,
      };
      this.cachedDiagnose = failed;
      return failed;
    }
  }

  async dispatch(method: Last30DaysCommand, raw: unknown, signal: AbortSignal): Promise<unknown> {
    if (method === 'last30days/install') {
      const req = last30DaysCommands[method].parse(raw);
      await this.access.lock(async () => {
        this.access.active(req.account_id);
        await installLocalLast30DaysSkill();
        this.cachedDiagnose = null;
      });
      return this.runDiagnose(signal);
    }
    if (method === 'last30days/diagnose') {
      const req = last30DaysCommands[method].parse(raw);
      await this.access.lock(async () => {
        this.access.active(req.account_id);
      });
      return this.runDiagnose(signal);
    }

    if (method === 'last30days/overview') {
      const req = last30DaysCommands[method].parse(raw);
      await this.access.lock(async () => {
        this.access.active(req.account_id);
      });
      const diagnose = this.cachedDiagnose ?? (await this.runDiagnose(signal));
      const runs = await this.access.lock(async () => {
        this.access.active(req.account_id);
        return this.listRuns(req.account_id);
      });
      const overview: Last30DaysOverview = { diagnose, runs };
      return overview;
    }

    if (method === 'last30days/deleteRun') {
      const req = last30DaysCommands[method].parse(raw);
      return this.access.lock(async () => {
        this.access.active(req.account_id);
        const table = (await this.open()).table('runs');
        await table.delete(`${req.account_id}.${req.runId}`);
        return { deleted: true, runs: await this.listRuns(req.account_id) };
      });
    }

    // last30days/search — execute subprocess outside account lock
    const req = last30DaysCommands['last30days/search'].parse(raw);
    assertBusinessData(req);
    await this.access.lock(async () => {
      this.access.active(req.account_id);
      signal.throwIfAborted();
    });
    const scriptPath = this.resolveScript();
    if (!scriptPath) {
      throw new WewriteServiceError(
        'last30days-not-installed',
        '本机未检测到 last30days-cn Skill，请先安装 last30days-cn 后再发起近 30 天调研。',
      );
    }
    const selectedPlatforms: Last30DaysPlatform[] = req.platforms?.length
      ? [...new Set(req.platforms)]
      : [...LAST30DAYS_PLATFORMS];
    const args: string[] = [req.topic, '--emit', 'json'];
    if (req.depth === 'quick') args.push('--quick');
    else if (req.depth === 'deep') args.push('--deep');
    args.push('--search', selectedPlatforms.join(','));
    if (req.refresh) args.push('--refresh');

    const startedAt = Date.now();
    let stdout = '';
    try {
      const res = await this.execScript(scriptPath, args, signal, req.account_id);
      stdout = res.stdout;
    } catch (error) {
      signal.throwIfAborted();
      const msg = redactLogText(error instanceof Error ? error.message : String(error)).slice(0, 320);
      throw new WewriteServiceError('last30days-exec-failed', `last30days-skill 执行失败：${msg}`);
    }
    const run = parseLast30DaysReport(stdout, {
      accountId: req.account_id,
      topic: req.topic,
      depth: req.depth,
      selectedPlatforms,
      elapsedMs: Date.now() - startedAt,
      nowIso: this.nowIso(),
    });
    assertBusinessData(run);

    return this.access.lock(async () => {
      this.access.active(req.account_id);
      const table = (await this.open()).table('runs');
      await table.put(`${req.account_id}.${run.runId}`, run);
      const allRuns = await this.listRuns(req.account_id);
      if (allRuns.length > MAX_RUNS_PER_ACCOUNT) {
        for (const stale of allRuns.slice(MAX_RUNS_PER_ACCOUNT)) {
          await table.delete(`${req.account_id}.${stale.runId}`);
        }
      }
      const trimmed = allRuns.slice(0, MAX_RUNS_PER_ACCOUNT);
      const out: Last30DaysSearchResult = { run, runs: trimmed };
      return out;
    });
  }

  async close() {
    await (await this.domain)?.close();
  }
}
