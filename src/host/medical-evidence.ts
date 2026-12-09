import { createHash } from 'node:crypto';
import type { ArticleDetail } from '../shared/contract';
import type { DeliveryRecord, ReviewFields, ReviewState } from '../shared/delivery';
import type { LibraryDetail, LibraryRights } from '../shared/library';
import { evidenceParagraphs, type EvidenceClaim, type EvidenceRef, type EvidenceState } from '../shared/medical-evidence';

export type EvidencePurpose = 'local' | 'deliver' | 'model' | 'visual' | 'image' | 'generation';
export interface EvidenceAccess {
  read(account: string, id: string): Promise<LibraryDetail>;
  medical(account: string, article: string): Promise<boolean>;
  allowed(account: string, rights: LibraryRights, purpose: EvidencePurpose, provider?: string): Promise<boolean>;
}

const medicalText = /诊断|确诊|病程|疾病|临床|诊疗|治疗|疗效|用药|药物|服药|剂量|处方|适应[证症]|禁忌[证症]?|不良反应|并发症|患病|癌症|肿瘤|糖尿病|肾病|高血压|心梗|脑梗|透析|胰岛素|感染率|发病率|死亡率|治愈|根治|血糖|心血管|病理|病因|病灶|病症|\b(?:diagnos(?:is|ed)|treatment|dosage|diabetes|hypertension|clinical trial)\b/i;
export const medicalTrack = /医疗|医学|慢病|疾病|临床|糖尿病|肾病|用药|医药|实用分享/;

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Problem = Pick<EvidenceState, 'state' | 'reason'>;
const unavailable = (reason: string): Problem => ({ state:'unavailable', reason });
const stale = (reason: string): Problem => ({ state:'stale', reason });

/** One projection under the host account lock. No source text is copied into delivery records. */
export class MedicalEvidence {
  private readonly sources = new Map<string, Promise<LibraryDetail | undefined>>();
  private readonly paragraphs: string[];
  constructor(private readonly access: EvidenceAccess | undefined, private readonly article: ArticleDetail,
    private readonly version: string, private readonly record: DeliveryRecord) {
    this.paragraphs = evidenceParagraphs(article.markdown);
  }

  private source(id: string) {
    if (!this.sources.has(id)) this.sources.set(id,
      this.access?.read(this.record.account_id,id).catch(() => undefined) ?? Promise.resolve(undefined));
    return this.sources.get(id)!;
  }
  private async checkRef(ref: EvidenceRef, purpose: EvidencePurpose, provider?: string): Promise<Problem | undefined> {
    const source = await this.source(ref.id);
    if (!source || source.id !== ref.id || !source.rights.local) return unavailable('来源不可在当前账号查阅，请补证或重新核对权限');
    if (source.latestVersion !== ref.version || source.version !== ref.version) return stale('来源版本已更新，请核对旧版与新版并重新定位');
    if (source.revision !== ref.revision) return stale('来源或授权已变化，请重新关联当前版本并核对');
    const paragraph = evidenceParagraphs(source.text)[ref.paragraph - 1];
    if (!paragraph || createHash('sha256').update(paragraph,'utf8').digest('hex') !== ref.fingerprint)
      return stale('来源段落或指纹不匹配，请重新定位');
    if (purpose !== 'local' && !await this.access?.allowed(this.record.account_id,source.rights,purpose,provider))
      return unavailable('来源缺少本次交付或模型使用授权');
  }
  private located(claim: EvidenceClaim) {
    const paragraph = this.paragraphs[claim.paragraph - 1];
    return !!paragraph && paragraph.indexOf(claim.quote) >= 0 && paragraph.indexOf(claim.quote) === paragraph.lastIndexOf(claim.quote);
  }
  async states(purpose: EvidencePurpose = 'local', provider?: string) {
    return (await this.evaluate(purpose,provider)).states;
  }
  /** A draft can contain open editorial questions, but can only use currently authorized source versions. */
  async draftStates(purpose: EvidencePurpose, provider?: string) {
    const {states,sourceIssue} = await this.evaluate(purpose,provider);
    if (sourceIssue) throw Error(sourceIssue.reason);
    return states;
  }
  async evaluate(purpose: EvidencePurpose, provider?: string) {
    const snapshot = this.record.evidence;
    const states: EvidenceState[] = [];
    let sourceIssue: Problem | undefined;
    for (const claim of snapshot?.claims ?? []) {
      let problem: Problem | undefined;
      for (const ref of claim.refs) {
        const issue = await this.checkRef(ref,purpose,provider);
        if (issue && (!sourceIssue || issue.state === 'unavailable')) sourceIssue = issue;
        if (issue && (!problem || issue.state === 'unavailable')) problem = issue;
      }
      if (!problem && (snapshot?.sourceVersion !== this.version || !this.located(claim)))
        problem = stale('母稿版本或原句位置已变化，请重新定位并核对');
      if (!problem && !claim.refs.length && (claim.decision === 'pending' || claim.decision === 'verified'))
        problem = {state:'pending',reason:'尚未关联来源段落'};
      states.push({id:claim.id,...(problem ?? {state:claim.decision,reason:claim.note})});
    }
    return {states,sourceIssue};
  }
  async required(fields?: ReviewFields) {
    return !!this.record.evidence || medicalText.test([this.article.title,this.article.digest,this.article.markdown,
      ...fields?.claims.map(c => c.claim) ?? []].join('\n')) ||
      !!await this.access?.medical(this.record.account_id,this.article.id);
  }
  async reviewState(states: EvidenceState[]): Promise<ReviewState> {
    const last = this.record.reviews.at(-1);
    if (!last) return 'pending';
    if (last.sourceVersion !== this.version) return 'stale';
    if (last.decision !== 'approved') return last.decision;
    if (await this.required(last) && (!states.length || states.some(c => c.state !== 'verified') ||
      !equal(last.evidence,this.record.evidence))) return 'stale';
    return 'approved';
  }
  async checkApproval(fields: ReviewFields) {
    if (fields.decision !== 'approved' || !await this.required(fields)) return;
    const states = await this.states();
    if (!states.length) throw Error('医学主张须先定位母稿原句并逐条核对来源');
    const incomplete = states.find(row => row.state !== 'verified');
    if (incomplete) throw Error('医学主张尚未完成来源核对。' + incomplete.reason);
    // A minor manuscript edit cannot clear a previously identified claim that is still in the text.
    const prior = this.record.evidenceHistory?.findLast(h => h.snapshot.sourceVersion !== this.version)?.snapshot;
    const current = this.record.evidence!;
    for (const claim of prior?.claims ?? []) {
      if (this.paragraphs.some(p => p.includes(claim.quote)) && !current.claims.some(c => c.quote.includes(claim.quote)))
        throw Error('上版登记的主张仍在当前母稿中，请重新定位并核对');
    }
  }
  async save(claims: EvidenceClaim[], now: string) {
    const prior = this.record.evidence;
    const current = prior?.sourceVersion === this.version ? prior : undefined;
    const previous = new Map(current?.claims.map(c => [c.id,c]));
    if (!claims.length) throw Error('请至少登记一条主张，保留尚待处理的核验项');
    if (current?.claims.some(row => !claims.some(c => c.id === row.id)))
      throw Error('当前母稿已登记的主张须保留，请登记修改意见或待判断原因');
    for (const claim of claims) {
      const old = previous.get(claim.id);
      if (!this.located(claim)) throw Error('主张原句未在选定段落唯一命中，请补充前后文并重新定位');
      if (old && (old.quote !== claim.quote || old.paragraph !== claim.paragraph))
        throw Error('同一版本已登记的原句须保留，请另行登记新的主张');
      if (claim.decision === 'verified' && (!claim.refs.length || claim.refs.some(ref => !old?.refs.some(r => r.id === ref.id))))
        throw Error('请先关联来源段落并保存，再单独核对该主张');
      for (const ref of claim.refs) {
        const existing = old?.refs.some(saved => equal(saved,ref));
        const issue = await this.checkRef(ref,'local');
        // A stale, previously saved binding can remain while another claim is repaired.
        if (issue && (!existing || (claim.decision === 'verified' && !equal(claim,old)))) throw Error(issue.reason);
      }
    }
    if (current && equal(current.claims,claims)) return false;
    this.record.evidence = {sourceVersion:this.version,revision:this.record.revision+1,claims};
    (this.record.evidenceHistory ??= []).push({at:now,snapshot:this.record.evidence});
    this.record.drafts = this.record.drafts.map(d => ({...d, reviewedAt:'', reviewedBy:''}));
    return true;
  }
}
