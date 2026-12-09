import { allowsImageRecipients } from '../shared/library';
import { randomUUID } from 'node:crypto';
import { readPersonalFeishuDocument } from './feishu-document';
import { libraryArticleSource } from '../shared/library-article';
import type { ConvertInput } from '../render/convert';
import { libraryArticlePreview, type CheckExportImages } from './library-article-preview';
import { libraryCommands } from '../shared/library';
import { topicCommands } from '../shared/topic-center';
import type { StoredStrategy } from '../shared/strategy';
import { TopicCenterStore } from './topic-center';
import { peerCommands } from '../shared/peer-research';
import { PeerResearchStore } from './peer-research';
import { scanLibraryDirectory } from './library-scan';
import { LibraryStore } from './library-store';
import type { StorageDomainService } from './platform';
import { writingCommands, type WritingCommand, type WritingStartResult } from '../shared/writing-brief';
import { WritingBriefStore } from './writing-brief';
import { modelRight, WritingBriefRuns, type ArticlePurpose, type WritingAccess } from './writing-brief-runs';
import type { WeWriteService } from './service';
import type { EvidencePurpose } from './medical-evidence';
import type { LibraryRights } from '../shared/library';
import type { V3MaterialInput } from '../shared/v3-materials';
import { resolveV3Materials } from './v3-materials';

type ScannedDirectory = Awaited<ReturnType<typeof scanLibraryDirectory>>;
type Command = keyof typeof libraryCommands;
interface Access extends WritingAccess {
  active(id: string): void;
  strategy(id: string): Promise<StoredStrategy | null>;
  serialize<T>(task: () => Promise<T>): Promise<T>;
}

export class AccountLibrary {
  v3ArticleAllowed?: (account: string, articleId: string, purpose: ArticlePurpose, provider?: string) => Promise<boolean>;
  private readonly store: LibraryStore;
  private readonly research: PeerResearchStore;
  private readonly topics: TopicCenterStore;
  private readonly briefs: WritingBriefStore;
  private readonly writingRuns: WritingBriefRuns;
  private scanning?: AbortController;
  private preview?: { account: string; token: string; scan: ScannedDirectory; revision: number };
  private expiry?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(
    domains: StorageDomainService,
    private readonly access: Access,
  ) {
    this.store = new LibraryStore(domains);
    this.research = new PeerResearchStore(domains, this.store);
    this.topics = new TopicCenterStore(domains, this.store, this.research, access.strategy);
    this.briefs = new WritingBriefStore(domains,this.topics,this.store);
    this.writingRuns = new WritingBriefRuns(this.briefs,access);
  }

  // Switching accounts or opening a replacement preview releases the captured file bytes.
  discardPreview() {
    this.scanning?.abort();
    this.scanning = undefined;
    clearTimeout(this.expiry);
    this.preview = undefined;
  }

  private async preflight(id: string, directory: string, signal: AbortSignal, keepBothFormats?: boolean, savedDirectory?: boolean) {
    const operation = await this.access.serialize(async () => {
      this.access.active(id);
      signal.throwIfAborted();
      if (this.closed) throw Error('资料库已关闭');
      this.discardPreview();
      this.scanning = new AbortController();
      return this.scanning;
    });
    const lifetime = AbortSignal.any([signal, operation.signal]);
    try {
      const expected = savedDirectory ? await this.store.watchDirectory(id) : undefined;
      if (savedDirectory && !expected) throw Error('请先设置固定采集目录');
      const scan = await scanLibraryDirectory(expected?.directory ?? directory, lifetime, keepBothFormats, expected);
      return await this.access.serialize(async () => {
        lifetime.throwIfAborted();
        this.access.active(id);
        const { revision, rows } = await this.store.plan(id, scan);
        lifetime.throwIfAborted();
        if (expected && scan.grant) await this.store.saveWatchDirectory(id, scan.grant, scan);
        const token = randomUUID();
        this.preview = { account: id, token, scan, revision };
        this.expiry = setTimeout(() => {
          if (this.preview?.token === token) this.preview = undefined;
        }, 10 * 60_000);
        this.expiry.unref();
        return { token, sourceName: scan.sourceName, canRemember: !!scan.grant, rows, pairs: scan.pairs };
      });
    } finally {
      if (this.scanning === operation) this.scanning = undefined;
    }
  }

  async dispatch(method: Command, raw: unknown, signal: AbortSignal): Promise<unknown> {
    if (method === 'library/syncFeishu') {
      const { account_id, id, revision, markdown } = libraryCommands[method].parse(raw);
      const url = await this.access.serialize(async () => {
        this.access.active(account_id);
        const item = await this.store.item(account_id, id);
        if (item.kind !== 'feishu' || item.revision !== revision) throw Error('来源已变更，请刷新资料详情');
        if (item.latestVersion && !item.rights.local) throw Error('本机使用权已撤回，请先核对权限');
        return item.sources[0].path;
      });
      const text = markdown ?? await readPersonalFeishuDocument(url, signal);
      return this.access.serialize(async () => {
        signal.throwIfAborted();
        this.access.active(account_id);
        return this.store.syncFeishu(account_id, id, revision, text, markdown === undefined);
      });
    }
    if (method === 'library/preflight') {
      const { account_id, directory, keepBothFormats, savedDirectory } = libraryCommands[method].parse(raw);
      return this.preflight(account_id, directory, signal, keepBothFormats, savedDirectory);
    }
    return this.access.serialize(async () => {
      signal.throwIfAborted();
      const { account_id } = libraryCommands[method].parse(raw);
      this.access.active(account_id);
      switch (method) {
        case 'library/assetData': {
          const { id, version, hash, thumbnail } = libraryCommands[method].parse(raw);
          return this.store.assetData(account_id, id, version, hash, signal, thumbnail);
        }
        case 'library/watchDir/get': {
          const saved = await this.store.watchDirectory(account_id);
          return { directory: saved?.directory ?? '', lastScannedAt: saved?.lastScannedAt ?? null };
        }
        case 'library/watchDir/set': {
          const { token } = libraryCommands[method].parse(raw);
          const preview = this.preview;
          if (!preview || preview.account !== account_id || preview.token !== token || !preview.scan.grant)
            throw Error('请选择并预检需授权的本机目录');
          return this.store.saveWatchDirectory(account_id, preview.scan.grant, preview.scan);
        }
        case 'library/search': return this.store.search(account_id, libraryCommands[method].parse(raw).query, signal);
        case 'library/list':
          return this.store.list(account_id);
        case 'library/openArticle': {
          const { id, version } = libraryCommands[method].parse(raw);
          const source = await this.store.read(account_id, id, version);
          if (!source.rights.local || !source.text.trim()) throw Error('当前版本没有可在本机打开的正文');
          const service = await this.access.writer(account_id);
          const article = await service.openLibraryArticle(id, version, source.title, source.text);
          return { id: article.id };
        }
        case 'library/read': {
          const { id, version } = libraryCommands[method].parse(raw);
          return this.store.read(account_id, id, version);
        }
        case 'library/commit': {
          const { token, category } = libraryCommands[method].parse(raw);
          const cached = this.preview;
          if (!cached || cached.account !== account_id || cached.token !== token)
            throw Error('导入预检已失效，请重新预检目录');
          const result = await this.store.commit(
            account_id,
            cached.scan,
            category,
            cached.revision,
          );
          this.discardPreview();
          return result;
        }
        case 'library/cancel': {
          const { token } = libraryCommands[method].parse(raw);
          if (this.preview?.account === account_id && this.preview.token === token)
            this.discardPreview();
          return { ok: true };
        }
        case 'library/rights': {
          const { id, revision, rights } = libraryCommands[method].parse(raw);
          return this.store.rights(account_id, id, revision, rights);
        }
        case 'library/feishu': {
          const { name, url, category } = libraryCommands[method].parse(raw);
          return this.store.feishu(account_id, name, url, category);
        }
      }
    });
  }

  peer(method: keyof typeof peerCommands, raw: unknown, signal: AbortSignal) {
    return this.access.serialize(async () => {
      signal.throwIfAborted();
      const authorize = <T extends { account_id: string }>(input: T) => {
        this.access.active(input.account_id);
        return input;
      };
      if (method === 'peer/list') return this.research.list(authorize(peerCommands[method].parse(raw)));
      if (method === 'peer/read') {
        const { account_id, id } = authorize(peerCommands[method].parse(raw));
        return this.research.read(account_id, id);
      }
      return this.research.save(authorize(peerCommands[method].parse(raw)));
    });
  }

  topic(method: keyof typeof topicCommands, raw: unknown, signal: AbortSignal) {
    return this.access.serialize(async () => {
      signal.throwIfAborted();
      const authorize = <T extends { account_id: string }>(input: T) => {
        this.access.active(input.account_id);
        return input;
      };
      switch (method) {
        case 'topic/count': return this.topics.count(authorize(topicCommands[method].parse(raw)).account_id);
        case 'topic/sources': return this.topics.sources(authorize(topicCommands[method].parse(raw)).account_id);
        case 'topic/list': return this.topics.list(authorize(topicCommands[method].parse(raw)).account_id);
        case 'topic/read': {
          const { account_id, id } = authorize(topicCommands[method].parse(raw));
          return this.topics.read(account_id, id);
        }
        case 'topic/save': return this.topics.save(authorize(topicCommands[method].parse(raw)));
        case 'topic/enqueue':
        case 'topic/withdraw': return this.topics.transition(method, authorize(topicCommands[method].parse(raw)));
      }
    });
  }

  dailyWork(background: Pick<WritingAccess,'active'|'writer'>) {
    const runs = new WritingBriefRuns(this.briefs,{...this.access,...background});
    return {
      list: async (account:string) => {
        await runs.refresh(account,[...(await this.briefs.records(account)).values()]);
        return (await this.briefs.list(account)).items;
      },
      start: (account:string,item: import('../shared/writing-brief').WritingStartItem) =>
        runs.start(account,item,'daily_'+account),
    };
  }
  previewArticle(account: string, source: {id:string; version:number}, input: ConvertInput, checkImages?: CheckExportImages,
    generated?: ReturnType<WeWriteService['articleBodyImages']>, visualAllowed?: boolean, metadataOnly = false) {
    return libraryArticlePreview(this.store, account, source, input.markdown, input.theme ?? '', input, checkImages, generated, visualAllowed, metadataOnly);
  }
  /** The caller holds the account lock while resolving a request or committing its response. */
  async resolveV3Materials(account: string, inputs: readonly V3MaterialInput[], purpose: ArticlePurpose = 'local', provider?: string) {
    this.access.active(account);
    const bundle = await resolveV3Materials({
      readLibrary: (id, source, version) => this.store.read(id, source, version),
      readTopic: (id, source) => this.topics.read(id, source),
      allowed: (id, rights, use, recipient) => this.evidenceAllowed(id, rights, use, recipient),
    }, account, inputs, purpose, provider);
    this.access.active(account);
    return bundle;
  }

  private async v3Allows(account: string, articleId: string, purpose: ArticlePurpose, provider?: string) {
    if (!articleId.startsWith('art_v3_')) return true;
    return this.v3ArticleAllowed ? this.v3ArticleAllowed(account, articleId, purpose, provider) : false;
  }
  async hiddenRecords(id: string, service: WeWriteService) {
    const hidden = await this.writingRuns.hiddenRecords(id, service);
    const articles = service.listArticles();
    for (const article of articles) {
      if (!await this.v3Allows(id, article.id, 'local')) hidden.articleIds.add(article.id);
    }
    const linked = articles.filter(a => libraryArticleSource(a.id));
    if (linked.length) {
      const items = new Map((await this.store.list(id)).items.map(item => [item.id,item]));
      for (const article of linked) {
        const source = libraryArticleSource(article.id)!;
        if (!items.get(source.id)?.rights.local) hidden.articleIds.add(article.id);
      }
    }
    for (const run of service.listRuns()) {
      if (run.articleId && (hidden.articleIds.has(run.articleId) || service.isArticleDeleted(run.articleId))) hidden.runIds.add(run.id);
    }
    return hidden;
  }
  async allowedHistoryRuns(account: string, service: WeWriteService, articleId: string) {
    if (!await this.v3Allows(account, articleId, 'local')) return new Set<string | undefined>();
    return this.writingRuns.allowedHistoryRuns(account,service,articleId);
  }
  readEvidence(account: string, id: string) {
    return this.store.read(account,id);
  }
  async medicalBrief(account: string, articleId: string) {
    const records = await this.briefs.records(account);
    if (!records.size) return false;
    const runs = new Set((await this.access.writer(account)).currentRevisionRuns(articleId));
    for (const record of records.values()) {
      if (record.attempts.some(a => a.articleId === articleId || runs.has(a.runId)) &&
        (await this.topics.read(account,record.id)).fields.medical) return true;
    }
    return false;
  }
  async evidenceAllowed(account: string, rights: LibraryRights, purpose: EvidencePurpose, provider?: string) {
    if (!rights.local) return false;
    if (purpose === 'local') return true;
    if (purpose !== 'generation' && !rights.quote) return false;
    if (purpose === 'model' || purpose === 'generation') {
      const key = modelRight(provider ?? (await this.access.writer(account)).settings.llmDefault.provider);
      return !!key && rights[key];
    }
    if (purpose === 'visual') return rights.visual;
    if (purpose !== 'image') return true;
    const providers = provider ? [provider] : (await this.access.writer(account)).settings.imageProviders.map(p => p.providerId);
    return rights.visual && allowsImageRecipients(rights, providers);
  }
  async canDeliverArticle(id: string, articleId: string, purpose: ArticlePurpose = 'deliver', provider?: string) {
    if ((await this.access.writer(id)).isArticleDeleted(articleId)) return false;
    return this.sourceAllowsArticle(id, articleId, purpose, provider);
  }
  canChangeArticleDeletion(account: string, articleId: string) {
    return this.sourceAllowsArticle(account, articleId, 'local');
  }
  private async sourceAllowsArticle(id: string, articleId: string, purpose: ArticlePurpose, provider?: string) {
    if (!await this.v3Allows(id, articleId, purpose, provider)) return false;
    const source = libraryArticleSource(articleId);
    if (source) {
      const item = await this.store.item(id, source.id);
      const rights = item.rights;
      if (!rights.local) return false;
      if (purpose !== 'local') {
        if (source.version !== item.latestVersion) return false;
        if (purpose !== 'generation' && !rights.quote) return false;
        if (purpose === 'visual' || purpose === 'image') {
          if (!rights.visual) return false;
          if (purpose === 'image') {
            const chain = provider ? [provider] : (await this.access.writer(id)).settings.imageProviders.map(p => p.providerId);
            if (!allowsImageRecipients(rights, chain)) return false;
          }
        }
        if (purpose === 'model' || purpose === 'generation') {
          const key = modelRight(provider ?? (await this.access.writer(id)).settings.llmDefault.provider);
          if (!key || !rights[key]) return false;
        }
      }
    }
    return this.writingRuns.canDeliverArticle(id,articleId,purpose,provider);
  }

  brief(method: WritingCommand, raw: unknown, signal: AbortSignal) {
    const input = writingCommands[method].parse(raw);
    const account = input.account_id;
    return this.access.serialize(async () => {
      signal.throwIfAborted();
      this.access.active(account);
      switch (method) {
        case 'brief/start': {
          const results: WritingStartResult[] = [];
          for (const item of writingCommands[method].parse(raw).items) {
            signal.throwIfAborted();
            try { results.push(await this.writingRuns.start(account,item)); }
            catch (error) { results.push({id:item.id,error:error instanceof Error ? error.message : '写作启动失败'}); }
          }
          return {items:results};
        }
        case 'brief/list':
          await this.writingRuns.refresh(account,[...(await this.briefs.records(account)).values()]);
          return this.briefs.list(account);
        case 'brief/read': {
          const {id} = writingCommands[method].parse(raw);
          const record = await this.briefs.record(account,id);
          if (record) await this.writingRuns.refresh(account,[record]);
          return this.briefs.read(account,id);
        }
        default:
          return this.briefs.edit(method, writingCommands[method].parse(raw));
      }
    });
  }

  close() {
    this.closed = true;
    this.discardPreview();
    return Promise.all([this.store.close(), this.research.close(), this.topics.close(), this.briefs.close()]);
  }
}
