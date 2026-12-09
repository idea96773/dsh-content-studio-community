import type { AccountProfile } from '../shared/accounts';
import type { ArticleDetail } from '../shared/contract';
import type { StoredStrategy } from '../shared/strategy';
import {
  TITLE_BODY_LIMIT,
  titleCommands,
  type TitleInput,
  type TitleMode,
  type TitlePromptConfigureInput,
  type TitlePromptOverview,
} from '../shared/title-lab';
import type { StorageDomainService } from './platform';
import type { WeWriteService } from './service';
import { WewriteServiceError } from './service-errors';
import { TitleLabStore } from './title-lab';
import {
  DEFAULT_TITLE_PROMPT_ASSETS,
  assertTitlePromptSource,
  inspectTitlePrompt,
  readLocalPromptFileBytes,
  readTitlePromptForView,
} from './title-prompt';

interface AccountAccess {
  serialize<T>(action: () => Promise<T>): Promise<T>;
  activeAccount(id: string): AccountProfile;
  strategy(id: string): Promise<StoredStrategy | null>;
  articles(id: string): Promise<WeWriteService>;
  allowArticle?(account: string, article: string, purpose: 'local' | 'model'): Promise<boolean>;
  textModel?(): { provider?: string; model?: string };
}

export class AccountTitleLab {
  private readonly store: TitleLabStore;

  constructor(
    domains: StorageDomainService,
    private readonly access: AccountAccess,
  ) {
    this.store = new TitleLabStore(domains);
  }

  private async withArticle<T>(
    id: string,
    input: TitleInput,
    action: (article: ArticleDetail | null) => Promise<T>,
  ) {
    if (!input.articleId) return action(null);
    if (this.access.allowArticle && !(await this.access.allowArticle(id, input.articleId, 'local')))
      throw Error('关联稿件的来源需重新核对');
    const service = await this.access.articles(id);
    return service.withTitleSource(input.articleId, action);
  }

  private async promptOverview(signal: AbortSignal): Promise<TitlePromptOverview> {
    const [feishuCfg, skillCfg] = await Promise.all([
      this.store.readPromptConfig('feishu'),
      this.store.readPromptConfig('skill'),
    ]);
    const [feishu, skill] = await Promise.all([
      inspectTitlePrompt('feishu', feishuCfg, signal),
      inspectTitlePrompt('skill', skillCfg, signal),
    ]);
    const llm = this.access.textModel?.() ?? {};
    const provider = llm.provider?.trim() ?? '';
    const model = llm.model?.trim() ?? '';
    return {
      modes: { feishu, skill },
      textModel: {
        configured: Boolean(provider && model),
        provider,
        model,
      },
    };
  }

  private async configurePrompt(
    input: TitlePromptConfigureInput,
    signal: AbortSignal,
  ): Promise<TitlePromptOverview> {
    if (input.reset) {
      await this.store.clearPromptConfig(input.mode);
      return this.promptOverview(signal);
    }
    const existing = await this.store.readPromptConfig(input.mode);
    const targetPath = input.path?.trim() || existing?.path || '';
    const envVar = DEFAULT_TITLE_PROMPT_ASSETS[input.mode].env;
    const envPath = process.env[envVar];
    if (envPath !== undefined && input.path?.trim() && input.path.trim() !== envPath) {
      throw new WewriteServiceError('title-prompt-path', `当前生效路径由 ${envVar} 指定。请先移除覆盖，再保存其他路径。`);
    }
    const effectivePath = envPath ?? targetPath;
    if (!effectivePath) {
      throw new WewriteServiceError('title-prompt-path', '请输入本机提示词原件的绝对文件路径');
    }
    const inspected = await readLocalPromptFileBytes(effectivePath, signal, envVar);
    assertTitlePromptSource(input.mode, effectivePath, inspected.bytes, inspected.sha256);
    const defaults = DEFAULT_TITLE_PROMPT_ASSETS[input.mode];
    const matchesDefault = inspected.sha256 === defaults.promptSha256;
    const matchesExisting = Boolean(existing?.promptSha256 && inspected.sha256 === existing.promptSha256);

    if (!matchesDefault && !matchesExisting) {
      if (!input.confirmNewVersion) {
        throw new WewriteServiceError(
          'title-prompt-confirm-required',
          `文件 SHA-256（${inspected.sha256.slice(0, 12)}…）与当前登记版本不一致。请核对原件真实性后填写版本标识并勾选「人工确认登记此新版本」。`,
        );
      }
      const label = input.versionLabel?.trim() ?? '';
      if (!label) {
        throw new WewriteServiceError(
          'title-prompt-version-required',
          '登记新的原件版本前，请填写明确的版本标识（例如 feishu-2026-12-v2）',
        );
      }
      if (label === defaults.promptVersion || label === existing?.promptVersion) {
        throw new WewriteServiceError('title-prompt-version-required', '请为不同内容填写新的版本标识');
      }
      if (input.confirmedSha256 !== inspected.sha256) {
        throw new WewriteServiceError('title-prompt-integrity', '当前文件与人工核对的完整 SHA-256 不匹配，请重新核对原件');
      }
      await this.store.savePromptConfig({
        mode: input.mode,
        ...(targetPath ? { path: targetPath } : {}),
        promptVersion: label,
        promptSha256: inspected.sha256,
        updatedAt: new Date().toISOString(),
      });
      return this.promptOverview(signal);
    }

    await this.store.savePromptConfig({
      mode: input.mode,
      ...(targetPath ? { path: targetPath } : {}),
      ...(matchesExisting && existing?.promptVersion && existing?.promptSha256
        ? { promptVersion: existing.promptVersion, promptSha256: existing.promptSha256 }
        : {}),
      updatedAt: new Date().toISOString(),
    });
    return this.promptOverview(signal);
  }

  private async generate(id: string, mode: TitleMode, input: TitleInput, signal: AbortSignal) {
    const context = () =>
      this.access.serialize(async () => {
        const account = this.access.activeAccount(id);
        if (input.articleId && this.access.allowArticle && !(await this.access.allowArticle(id, input.articleId, 'model')))
          throw Error('关联稿件未获当前文本模型使用授权');
        const strategy = await this.access.strategy(id);
        const promptConfig = await this.store.readPromptConfig(mode);
        return this.withArticle(id, input, async (article) => {
          if (input.articleId && !article) throw Error('当前账号中没有这篇稿件');
          const resolved = article ? { ...input, text: article.markdown } : input;
          if (!resolved.text.trim() || resolved.text.length > TITLE_BODY_LIMIT)
            throw Error('标题素材须为 1 至 100000 字，请选择合适的稿件或粘贴节选');
          return { account, strategy, resolved, articleRevision: article?.updatedAt ?? null, promptConfig };
        });
      });
    const start = await context();
    signal.throwIfAborted();
    const service = await this.access.articles(id);
    const generated = await service.generateTitles(
      { account_id: id, mode, input: start.resolved },
      start.strategy,
      start.account,
      signal,
      start.promptConfig,
    );
    return this.access.serialize(async () => {
      const account = this.access.activeAccount(id);
      if (input.articleId && this.access.allowArticle && !(await this.access.allowArticle(id, input.articleId, 'model')))
        throw Error('生成期间素材的模型使用授权已变化');
      const strategy = await this.access.strategy(id);
      if (
        account.name !== start.account.name ||
        account.track !== start.account.track ||
        strategy?.revision !== start.strategy?.revision
      )
        throw Error('生成期间账号或策略已更新，请重新生成');
      return this.withArticle(id, input, async (article) => {
        if (
          input.articleId &&
          (!article ||
            article.updatedAt !== start.articleRevision ||
            article.markdown !== start.resolved.text)
        )
          throw Error('生成期间原稿已变更，请重新生成');
        signal.throwIfAborted();
        return this.store.create(
          {
            account_id: id,
            mode,
            input: start.resolved,
            articleRevision: start.articleRevision,
            strategyRevision: strategy?.revision ?? null,
            promptVersion: generated.promptVersion,
            promptSha256: generated.promptSha256,
          },
          generated.output,
        );
      });
    });
  }

  dispatch(method: keyof typeof titleCommands, raw: unknown, signal: AbortSignal) {
    if (method === 'titles/generate') {
      const { account_id, mode, input } = titleCommands[method].parse(raw);
      return this.generate(account_id, mode, input, signal);
    }
    if (method === 'titles/prompt/status') {
      const { account_id } = titleCommands[method].parse(raw);
      return this.access.serialize(async () => {
        this.access.activeAccount(account_id);
        return this.promptOverview(signal);
      });
    }
    if (method === 'titles/prompt/read') {
      const { account_id, mode } = titleCommands[method].parse(raw);
      return this.access.serialize(async () => {
        this.access.activeAccount(account_id);
        const config = await this.store.readPromptConfig(mode);
        return readTitlePromptForView(mode, signal, config);
      });
    }
    if (method === 'titles/prompt/configure') {
      const input = titleCommands[method].parse(raw);
      return this.access.serialize(async () => {
        this.access.activeAccount(input.account_id);
        return this.configurePrompt(input, signal);
      });
    }
    return this.access.serialize(async () => {
      if (method === 'titles/list') {
        const { account_id } = titleCommands[method].parse(raw);
        this.access.activeAccount(account_id);
        return this.store.list(
          account_id,
          (id) => this.access.allowArticle?.(account_id, id, 'local') ?? Promise.resolve(true),
        );
      }
      const { account_id, batchId } = titleCommands[method].parse(raw);
      this.access.activeAccount(account_id);
      const batch = await this.store.read(account_id, batchId);
      return this.withArticle(account_id, batch.input, async (article) => {
        if (batch.input.articleId) {
          await this.store.refreshSource(account_id, batchId, {
            articleRevision: article?.updatedAt ?? null,
            text: article?.markdown ?? '',
          });
        }
        if (method === 'titles/review') return this.store.review(titleCommands[method].parse(raw));
        if (method === 'titles/select') return this.store.select(titleCommands[method].parse(raw));
        return this.store.read(
          account_id,
          batchId,
          titleCommands['titles/read'].parse(raw).revision,
        );
      });
    });
  }

  close() {
    return this.store.close();
  }
}
