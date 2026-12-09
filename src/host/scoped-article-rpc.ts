import { DEFAULT_IMAGE_COUNT, type RunParams } from '../shared/contract';
import type { StudioAccounts } from './accounts';
import { generateRewrite } from '../shared/article-rewrite';
import type { WeWriteService } from './service';
import type { ArticlePurpose } from './writing-brief-runs';


interface ScopedInput { action?: string; candidateId?:string; number?: number; expectedUpdatedAt?: string; title?: string; digest?: string; markdown?: string; theme?: string; id?: string; articleId?: string; creationKey?: string; runId?: string; callId?: string; params?: RunParams }
const restricted = () => Error('母稿关联的来源、授权或选题已变化，请重新核对。');

/** Keep provider IO outside the account lock. Commit the candidate only after a second access check. */
export async function scopedSelectionGenerate(accounts: StudioAccounts, service: WeWriteService,
  account: string | null, input: ScopedInput, signal: AbortSignal) {
  const request = generateRewrite.parse(input);
  const provider = service.settings.llmDefault.provider;
  const guarded = <T>(fn: () => Promise<T>) =>
    accounts.withArticleAccess(account, 'article/rewrite', request.articleId, undefined, async () => {
      if (account) {
        if (!await accounts.library.canDeliverArticle(account, request.articleId, 'generation', provider)) throw restricted();
        await accounts.checkDraftEvidenceUse(account, service, request.articleId, 'generation', provider);
      }
      return fn();
    });
  const { pending } = await guarded(async () => {
    if (service.settings.llmDefault.provider !== provider) throw Error('模型供应商已变化，请重新发起改写。');
    return { pending: service.rewriteText(service.selectionRewrites.source(request), signal) };
  });
  const result = await pending;
  return guarded(() => service.selectionRewrites.saveCandidate(request, result.text, signal, provider));
}

/** Enforce provenance even for legacy editor and workbench callers. The account lock also serializes revocation. */
export async function scopedArticleRpc(accounts: StudioAccounts, service: WeWriteService, account: string,
  method: string, input: ScopedInput, ticket: string | undefined, dispatch: () => Promise<unknown>) {
  const locked = <T>(fn: () => Promise<T>) => accounts.withArticleAccess(account,method,input.id,ticket,fn);
  async function check(articleId: string, purpose: ArticlePurpose, provider?: string) {
    if (!await accounts.library.canDeliverArticle(account,articleId,purpose,provider)) throw restricted();
    if (purpose !== 'local') await accounts.checkEvidenceUse(account,service,articleId,purpose,provider);
  }
  if (method === 'snapshot' || method === 'article/list' || method === 'run/detail') return locked(async () => {
    const hidden = await accounts.library.hiddenRecords(account,service);
    if (method === 'article/list') return service.listArticles().filter(a => !hidden.articleIds.has(a.id));
    if (method === 'run/detail') {
      const run = service.runDetail({runId:input.runId,callId:input.callId});
      if (hidden.runIds.has(run.id) || (run.articleId && hidden.articleIds.has(run.articleId))) throw restricted();
      return run;
    }
    const snapshot = await service.snapshot();
    return {...snapshot, articles:snapshot.articles.filter(a => !hidden.articleIds.has(a.id)),
      runs:snapshot.runs.filter(run => !hidden.runIds.has(run.id) && !(run.articleId && hidden.articleIds.has(run.articleId)))};
  });
  if (method === 'run/start' && !input.articleId) return locked(dispatch);
  if (method === 'run/start' && input.articleId && input.params) {
    const id = input.articleId, params = input.params;
    return locked(async () => {
      service.getArticle(id);
      const llm = {...service.settings.llmDefault,...params.llm};
      const checkModel = () => check(id,'generation',llm.provider);
      const checkImages = () => check(id,'image');
      await checkModel();
      if ((params.imageCount ?? DEFAULT_IMAGE_COUNT) > 0) await checkImages();
      return service.startRun({ trigger:'manual',articleId:id,params:{...params,llm},
        beforeModelCall:() => accounts.withRunningArticle(account,checkModel),
        withResultAccess: write => accounts.withRunResultAccess(checkModel,write),
        beforeImages:() => accounts.withRunningArticle(account,checkImages) });
    });
  }
  const id = input.articleId ?? input.id;
  if (method === 'article/rewrite' && !id) throw Error('请选择当前账号中需要改写的母稿');
  if (method === 'article/save') return locked(async () => {
    const candidate = id ?? (input.creationKey && 'art_import_' + input.creationKey);
    if (candidate && service.listArticles().some(a => a.id === candidate)) await check(candidate,'local');
    const saved = await dispatch() as ReturnType<WeWriteService['getArticle']>;
    return accounts.articleImageDetail(account, saved);
  });
  if (method === 'article/preview') return locked(async () => {
    if (id) await check(id, 'local');
    const article = id ? service.getArticle(id) : undefined;
    return accounts.renderArticle(account, id, {
      markdown: input.markdown ?? article?.markdown ?? '', theme: input.theme ?? article?.theme,
      title: input.title ?? article?.title, digest: input.digest ?? article?.digest,
    });
  });
  if (!id) return dispatch();
  if (method === 'article/history') return locked(async () => {
    await check(id,'local');
    return accounts.manuscriptHistory(account,service,id);
  });
  if (method === 'article/restore') return locked(async () => {
    await check(id,'local');
    const allowed = await accounts.library.allowedHistoryRuns(account,service,id);
    const restored = await service.restoreArticle(id,input.number!,input.expectedUpdatedAt!,allowed);
    return accounts.articleImageDetail(account, restored);
  });
  if (method === 'article/get') return locked(async () => {
    await check(id, 'local');
    return accounts.articleImageDetail(account, service.getArticle(id));
  });
  if (['image/coverPreview','image/bindCover'].includes(method)) return locked(async () => {
    await check(id,'local');
    return dispatch();
  });

  if (method === 'article/rewrite' && input.action) return locked(async () => {
    await check(id, 'local');
    if(input.action==='apply'){
      const provider=service.selectionRewrites.candidateProvider(id,input.candidateId!) ?? service.settings.llmDefault.provider;
      if(!await accounts.library.canDeliverArticle(account,id,'generation',provider))throw restricted();
      await accounts.checkDraftEvidenceUse(account,service,id,'generation',provider);
    }
    return dispatch();
  });
  if (method === 'article/rewrite' || method === 'image/generateCover') {
    const purpose = method === 'article/rewrite' ? 'generation' : 'image';
    // Initiate the request while authorized. Release the account lock during provider IO.
    const {pending} = await locked(async () => {
      service.getArticle(id);
      await check(id,purpose);
      return {pending:dispatch()};
    });
    const result = await pending;
    await locked(() => check(id,purpose));
    return result;
  }
  return dispatch();
}
