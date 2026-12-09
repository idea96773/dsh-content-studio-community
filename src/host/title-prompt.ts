import { builtinPack, builtinAssets } from './method-defaults';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { extname, join, relative } from 'node:path';
import type {
  TitleMode,
  TitlePromptConfig,
  TitlePromptReadResult,
  TitlePromptStatus,
} from '../shared/title-lab';
import { isLocalAbsolute, localFilesystem } from './library-filesystem';
import { WewriteServiceError } from './service-errors';

export const TITLE_PROMPT_MAX_BYTES = 64 * 1024;

export const DEFAULT_TITLE_PROMPT_ASSETS = {
  feishu: {
    ...builtinAssets.title,
    env: 'DSH_TITLE_FEISHU_PROMPT_PATH',
  },
  skill: {
    promptVersion: 'baokuan-title-generator-f8e13dc0',
    promptSha256: 'f8e13dc03fa7a908d10e2aea527b7ebe044a1ce08e8c447cb6077901c92714cf',
    env: 'DSH_TITLE_SKILL_PROMPT_PATH',
  },
} as const;

export function isSafeLocalPromptPath(filePath: string): boolean {
  return filePath === filePath.trim() && isLocalAbsolute(filePath) &&
    !filePath.split(/[/\\]/u).includes('..');
}

function defaultAssetPaths(mode: TitleMode): string[] {
  if (mode === 'skill') {
    return [
      join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills', 'baokuan-title-generator', 'SKILL.md'),
      join(homedir(), '.agents', 'skills', 'baokuan-title-generator', 'SKILL.md'),
    ];
  }
  return [];
}

/** Built-in byte identities are portable. Updated text must occupy a source
 * selected by the host, independently of the path supplied by a Studio client. */
export function assertTitlePromptSource(mode: TitleMode, path: string, bytes: Buffer, sha256: string) {
  const asset = DEFAULT_TITLE_PROMPT_ASSETS[mode];
  if (sha256 === asset.promptSha256) return;
  const hostPath = process.env[asset.env];
  const trusted = hostPath !== undefined ? [hostPath] : defaultAssetPaths(mode);
  if (!trusted.some((candidate) => isSafeLocalPromptPath(candidate) && relative(candidate, path) === '')) {
    throw new WewriteServiceError('title-prompt-source',
      `更新版本须来自本模式的默认原件位置，或由宿主环境变量 ${asset.env} 指定的本机文件。`);
  }
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (mode === 'skill') {
    const header = /^---\n([\s\S]*?)\n---(?:\n|$)/u.exec(text)?.[1];
    const names = header?.split('\n').filter((line) => /^name\s*:/u.test(line));
    if (extname(path).toLowerCase() === '.md' && names?.length === 1 &&
        /^name\s*:\s*(?:baokuan-title-generator|"baokuan-title-generator"|'baokuan-title-generator')\s*$/u.test(names[0])) return;
    throw new WewriteServiceError('title-prompt-source', '增强模式须使用 front matter 名称为 baokuan-title-generator 的 Markdown 原件');
  }
  const firstLine = text.split('\n', 1)[0];
  if (extname(path).toLowerCase() !== '.txt' || !firstLine.includes('标题')) {
    throw new WewriteServiceError('title-prompt-source', '飞书模式须使用首行标明标题方法的 TXT 原件');
  }
}

function resolveCandidatePaths(
  mode: TitleMode,
  config?: TitlePromptConfig | null,
): { source: TitlePromptStatus['source']; paths: (string | null)[]; envOverrideActive: boolean } {
  const envName = DEFAULT_TITLE_PROMPT_ASSETS[mode].env;
  const envOverride = process.env[envName];
  if (envOverride !== undefined) {
    if (!isSafeLocalPromptPath(envOverride)) {
      throw new WewriteServiceError('title-prompt-path', `请将宿主环境变量 ${envName} 设为本机原件的绝对路径`);
    }
    return { source: 'env', paths: [envOverride], envOverrideActive: true };
  }
  if (config?.path) {
    if (!isSafeLocalPromptPath(config.path)) {
      throw new WewriteServiceError('title-prompt-path', '已保存的本地原件路径无效，请重新配置本机绝对路径');
    }
    return { source: 'configured', paths: [config.path], envOverrideActive: false };
  }
  if (mode === 'feishu') return { source: 'bundled', paths: [null], envOverrideActive: false };
  return { source: 'default', paths: defaultAssetPaths(mode), envOverrideActive: false };
}

function resolveExpectedMeta(mode: TitleMode, config?: TitlePromptConfig | null) {
  const base = DEFAULT_TITLE_PROMPT_ASSETS[mode];
  if (config?.promptSha256 && config?.promptVersion) {
    return {
      promptVersion: config.promptVersion,
      promptSha256: config.promptSha256,
      customRegistered: config.promptSha256 !== base.promptSha256 || config.promptVersion !== base.promptVersion,
    };
  }
  return {
    promptVersion: base.promptVersion,
    promptSha256: base.promptSha256,
    customRegistered: false,
  };
}

export function computePromptSha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Verify the registered bytes before decoding. Do not normalize line endings or trim the result. */
export function verifyTitlePromptBytes(bytes: Buffer, sha256: string) {
  if (computePromptSha256(bytes) !== sha256)
    throw new WewriteServiceError('title-prompt-integrity', '标题原件 SHA-256 与登记版本不一致，请使用完整的已登记原件');
  return bytes.toString('utf8');
}

export async function readLocalPromptFileBytes(
  filePath: string,
  signal: AbortSignal,
  envHint?: string,
): Promise<{ bytes: Buffer; sha256: string; byteLength: number }> {
  if (!isSafeLocalPromptPath(filePath)) {
    throw new WewriteServiceError('title-prompt-path', '请填写本机原件的绝对文件路径（不支持相对路径、URL 或网络共享路径）');
  }
  signal.throwIfAborted();
  try {
    const fs = await localFilesystem(filePath, signal);
    try {
      if (!fs.selectedFile)
        throw new WewriteServiceError('title-prompt-integrity', '标题原件须为非空普通文件');
      const bytes = await fs.readSnapshot(fs.selectedFile, TITLE_PROMPT_MAX_BYTES, () => {});
      if (!bytes.length)
        throw new WewriteServiceError('title-prompt-integrity', '标题原件须为非空普通文件');
      // Decode only valid UTF-8 so that the text displayed and sent represents the registered bytes.
      try {
        if (bytes.includes(0)) throw Error();
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new WewriteServiceError('title-prompt-integrity', '标题原件须为 UTF-8 文本');
      }
      return { bytes, sha256: computePromptSha256(bytes), byteLength: bytes.byteLength };
    } finally {
      fs.close();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WewriteServiceError && error.code.startsWith('title-prompt-')) throw error;
    const detail = error as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
    if (detail.code === 'ENOENT' || detail.cause?.code === 'ENOENT') {
      throw new WewriteServiceError(
        'title-prompt-missing',
        envHint
          ? `未找到标题原件，请在标题实验室配置本机原件路径或在宿主中设置 ${envHint} 后重试`
          : '未找到指定路径的标题原件文件，请确认文件是否存在',
      );
    }
    throw new WewriteServiceError(
      'title-prompt-unreadable',
      envHint
        ? `无法读取标题原件，请检查路径配置或宿主环境变量 ${envHint} 与文件权限`
        : '无法读取指定路径的标题原件，请检查文件权限',
    );
  }
}

// A null path denotes the registered in-bundle asset, never a path supplied by an RPC client.
async function readCandidate(mode: TitleMode, path: string | null, signal: AbortSignal, env: string) {
  if (path !== null) {
    return readLocalPromptFileBytes(path, signal, env);
  }
  if (mode !== 'feishu') throw Error('未登记随插件交付的标题原件');
  const bytes = Buffer.from(builtinPack.title, 'utf8');
  const sha256 = computePromptSha256(bytes);
  if (sha256 !== DEFAULT_TITLE_PROMPT_ASSETS.feishu.promptSha256)
    throw new WewriteServiceError('title-prompt-integrity', '插件内标题原件校验失败，请重新更新试用版');
  return { bytes, sha256, byteLength: bytes.length };
}

export async function loadTitlePrompt(
  mode: TitleMode,
  signal: AbortSignal,
  config?: TitlePromptConfig | null,
): Promise<{ text: string; promptVersion: string; promptSha256: string }> {
  const { env } = DEFAULT_TITLE_PROMPT_ASSETS[mode];
  const { promptVersion, promptSha256 } = resolveExpectedMeta(mode, config);
  const { paths } = resolveCandidatePaths(mode, config);
  for (const path of paths) {
    signal.throwIfAborted();
    let bytes: Buffer;
    try {
      ({ bytes } = await readCandidate(mode, path, signal, env));
    } catch (error) {
      if (error instanceof WewriteServiceError && error.code === 'title-prompt-missing') continue;
      throw error;
    }
    const text = verifyTitlePromptBytes(bytes, promptSha256);
    if (path !== null) assertTitlePromptSource(mode, path, bytes, promptSha256);
    return {
      text,
      promptVersion,
      promptSha256,
    };
  }
  throw new WewriteServiceError('title-prompt-missing', `未找到标题原件，请在标题实验室配置本机原件路径或在宿主中配置 ${env} 后重试`);
}

export async function readTitlePromptForView(
  mode: TitleMode,
  signal: AbortSignal,
  config?: TitlePromptConfig | null,
): Promise<TitlePromptReadResult> {
  const { source } = resolveCandidatePaths(mode, config);
  const loaded = await loadTitlePrompt(mode, signal, config);
  return {
    mode,
    promptVersion: loaded.promptVersion,
    promptSha256: loaded.promptSha256,
    byteLength: Buffer.byteLength(loaded.text, 'utf8'),
    source,
    text: loaded.text,
  };
}

export async function inspectTitlePrompt(
  mode: TitleMode,
  config: TitlePromptConfig | null,
  signal: AbortSignal,
): Promise<TitlePromptStatus> {
  const { env } = DEFAULT_TITLE_PROMPT_ASSETS[mode];
  const { promptVersion, promptSha256, customRegistered } = resolveExpectedMeta(mode, config);
  const configuredPath = config?.path ?? null;

  let resolved: ReturnType<typeof resolveCandidatePaths>;
  try {
    resolved = resolveCandidatePaths(mode, config);
  } catch (error) {
    return {
      mode,
      status: 'invalid-path',
      source: process.env[env] !== undefined ? 'env' : 'configured',
      envVar: env,
      envOverrideActive: process.env[env] !== undefined,
      configuredPath,
      resolvedPath: null,
      expectedVersion: promptVersion,
      expectedSha256: promptSha256,
      actualSha256: null,
      byteLength: null,
      customRegistered,
      message: error instanceof Error ? error.message : '原件路径配置无效',
    };
  }

  for (const candidatePath of resolved.paths) {
    signal.throwIfAborted();
    try {
      const { bytes, sha256: actualSha256 } = await readCandidate(mode, candidatePath, signal, env);
      if (candidatePath !== null) assertTitlePromptSource(mode, candidatePath, bytes, actualSha256);
      if (actualSha256 !== promptSha256) {
        return {
          mode,
          status: 'hash-mismatch',
          source: resolved.source,
          envVar: env,
          envOverrideActive: resolved.envOverrideActive,
          configuredPath,
          resolvedPath: candidatePath,
          expectedVersion: promptVersion,
          expectedSha256: promptSha256,
          actualSha256,
          byteLength: bytes.byteLength,
          customRegistered,
          message: '原件文件存在，但 SHA-256 与当前登记版本不一致；如需使用该版本，请核对后在配置中人工确认登记新版本。',
        };
      }
      return {
        mode,
        status: 'ready',
        source: resolved.source,
        envVar: env,
        envOverrideActive: resolved.envOverrideActive,
        configuredPath,
        resolvedPath: candidatePath,
        expectedVersion: promptVersion,
        expectedSha256: promptSha256,
        actualSha256,
        byteLength: bytes.byteLength,
        customRegistered,
        message: '原件已通过 SHA-256 完整性校验，可直接用于标题生成与全文查看。',
      };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof WewriteServiceError && error.code === 'title-prompt-missing') continue;
      return {
        mode,
        status: 'unreadable',
        source: resolved.source,
        envVar: env,
        envOverrideActive: resolved.envOverrideActive,
        configuredPath,
        resolvedPath: candidatePath,
        expectedVersion: promptVersion,
        expectedSha256: promptSha256,
        actualSha256: null,
        byteLength: null,
        customRegistered,
        message: error instanceof WewriteServiceError ? error.message : `无法读取原件文件，请检查本机权限或 ${env} 配置。`,
      };
    }
  }

  return {
    mode,
    status: 'missing',
    source: resolved.source,
    envVar: env,
    envOverrideActive: resolved.envOverrideActive,
    configuredPath,
    resolvedPath: null,
    expectedVersion: promptVersion,
    expectedSha256: promptSha256,
    actualSha256: null,
    byteLength: null,
    customRegistered,
    message: `未检测到本机原件文件。可点击「配置原件路径」选择本机绝对路径，或在宿主环境变量中设置 ${env}。`,
  };
}
