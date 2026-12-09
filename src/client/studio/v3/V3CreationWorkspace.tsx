import { maxMethodBytes } from '@/shared/method-pack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountProfile } from '@/shared/accounts';
import type { DeliveryList } from '@/shared/delivery';
import type { LibraryItem, LibraryList, LibraryRights } from '@/shared/library';
import { decodeManuscript } from '@/shared/manuscript-import';
import type { TitleCandidate } from '@/shared/title-lab';
import type { TopicList } from '@/shared/topic-center';
import type { V3Selection } from '@/shared/v3-workflow';
import { v3MaterialInputs, type V3MaterialInput } from '@/shared/v3-materials';
import type { WewriteRpc } from '../../lib/rpc';
import { Icon } from '../../components/Icon';
import { useStore } from '../../store';
import { useAccountContext } from '../account-context';
import { ImportManuscript } from '../ImportManuscript';
import { Card, Empty, StudioButton } from '../ui';
import {
  defaultInlineRights,
  fromSessionMaterials,
  readStoredSessionId,
  toV3MaterialInputs,
  v3DeliveryList,
  v3GenerateTitles,
  v3PersonaRead,
  v3PersonaSave,
  v3Prepare,
  v3Read,
  v3RestrictMaterial,
  v3WriteBody,
  writeStoredSessionId,
  type DraftMaterialItem,
  type V3EntryMode,
  type V3PersonaChoice,
  type V3PersonaConfig,
  type V3SessionView,
  type V3VoiceMode,
} from './api';
import { V3PersonaStrip, V3TitleSelector } from './V3TitleSelector';
import { consumePrefillMaterials } from '../p08-storage';
import { flushSessionDrafts, SessionDraftWriter } from './session-draft';
import './v3-workspace.css';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sameInputs(session:V3SessionView, topic:string, materials:V3MaterialInput[]) {
  return session.topic===topic.trim() &&
    JSON.stringify(session.materials)===JSON.stringify(v3MaterialInputs.parse(materials));
}

function providerOutboundKey(provider: string | undefined): 'deepseek' | 'openai' | null {
  if (!provider) return null;
  if (/deepseek/i.test(provider)) return 'deepseek';
  if (/openai/i.test(provider)) return 'openai';
  return null;
}

function rightsSummary(rights: LibraryRights): string {
  const tags: string[] = [];
  if (rights.local) tags.push('本机');
  if (rights.deepseek) tags.push('DeepSeek');
  if (rights.openai) tags.push('OpenAI');
  if (rights.quote) tags.push('可引用');
  if (rights.visual) tags.push('可排版');
  return tags.length ? tags.join(' · ') : '无可用授权';
}

export function V3CreationWorkspace({
  initialEntry = 'materials',
  initialSessionId,
  fresh = false,
}: {
  initialEntry?: V3EntryMode;
  initialSessionId?: string;
  fresh?:boolean;
}) {
  const accounts = useAccountContext();
  const { navigate } = useStore();
  const active = accounts?.directory.accounts.find(
    (a) => a.account_id === accounts.directory.current && a.status === 'active',
  );

  if (!accounts || !active) {
    return (
      <div className="v3-page" data-testid="v3-account-required">
        <header className="v3-hero">
          <div>
            <h1>极简文章创作</h1>
            <p>请先选择一个工作账号，再从素材起稿、已有标题直写或直接为已有母稿排版交付。</p>
          </div>
        </header>
        <Card title="选择工作账号">
          <Empty icon="users">创作会话、素材授权、默认人设与待外审交付均按工作账号严格隔离。</Empty>
          <StudioButton primary onClick={() => navigate({ kind: 'accounts' })}>
            前往账号管理
          </StudioButton>
        </Card>
      </div>
    );
  }

  return (
    <AccountCreationWorkspace
      key={active.account_id + (initialSessionId ?? (fresh ? ':fresh' : ''))}
      account={active}
      rpc={accounts.strategyRpc}
      initialEntry={initialEntry}
      initialSessionId={initialSessionId} fresh={fresh}
    />
  );
}

function AccountCreationWorkspace({
  account,
  rpc,
  initialEntry,
  initialSessionId,
  fresh = false,
}: {
  account: AccountProfile;
  rpc: WewriteRpc;
  initialEntry: V3EntryMode;
  initialSessionId?: string;
  fresh?:boolean;
}) {
  const accountId = account.account_id;
  const { snapshot, navigate, refreshSnapshot, toast } = useStore();
  const [entry, setEntry] = useState<V3EntryMode>(initialEntry);
  useEffect(() => {
    setEntry(initialEntry);
  }, [initialEntry]);

  const [prefilledMaterials] = useState(() => initialSessionId || fresh ? [] : consumePrefillMaterials(accountId));
  const [existingId] = useState(()=>initialSessionId ?? (fresh || prefilledMaterials.length ? null : readStoredSessionId(accountId)));
  const [sessionId, setSessionId] = useState<string>(()=>existingId ?? crypto.randomUUID());
  const [session, setSession] = useState<V3SessionView | null>(null);
  const [restoring, setRestoring] = useState(Boolean(existingId));
  const [restoreFailed,setRestoreFailed] = useState(false);
  const [savedProgress,setSavedProgress]=useState<{id:string;saved:boolean}>();
  const draftSaved=savedProgress?.id===sessionId ? savedProgress.saved : null;
  const writer=useMemo(()=>new SessionDraftWriter(accountId,sessionId,rpc,
    saved=>setSavedProgress({id:sessionId,saved})),[accountId,sessionId,rpc]);
  const initialWriter=useRef(writer);
  const checkpoint=useRef('');
  const writeButton = useRef<HTMLButtonElement>(null);
  const [topic, setTopic] = useState(() => {
    try {
      const key = fresh ? 'dsh-studio.v3-prefill-topic.' + accountId : 'dsh-studio.v3-prefill-topic';
      const pre = window.sessionStorage.getItem(key) ?? '';
      if (pre) window.sessionStorage.removeItem(key);
      return pre;
    } catch {
      return '';
    }
  });
  const [materials, setMaterials] = useState<DraftMaterialItem[]>(() =>
    prefilledMaterials.map((item) => ({
      uid: crypto.randomUUID(),
      kind: 'library',
      id: item.id,
      version: item.version,
      label: item.title,
      rights: item.rights,
      rangeEnabled: false,
      rangeFrom: '0',
      rangeTo: '',
    })),
  );
  const [materialsDirty, setMaterialsDirty] = useState(() => prefilledMaterials.length > 0);

  // Paste & pickers
  const [pasteOpen, setPasteOpen] = useState(() => {
    try {
      const act = window.sessionStorage.getItem('dsh-studio.v3-prefill-action');
      if (act === 'paste') {
        window.sessionStorage.removeItem('dsh-studio.v3-prefill-action');
        return true;
      }
    } catch {
      /* noop */
    }
    return false;
  });
  const [pasteLabel, setPasteLabel] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteRights, setPasteRights] = useState<LibraryRights>(defaultInlineRights);

  const [pickerTab, setPickerTab] = useState<'none' | 'library' | 'topic'>(() => {
    try {
      const act = window.sessionStorage.getItem('dsh-studio.v3-prefill-action');
      if (act === 'library' || act === 'topic') {
        window.sessionStorage.removeItem('dsh-studio.v3-prefill-action');
        return act;
      }
    } catch {
      /* noop */
    }
    return 'none';
  });
  const [libraryList, setLibraryList] = useState<LibraryList | null>(null);
  const [topicList, setTopicList] = useState<TopicList | null>(null);
  const [manuscripts, setManuscripts] = useState<DeliveryList['items'] | null>(null);
  const [manuscriptQuery, setManuscriptQuery] = useState('');

  // Title selection (Entry 1) & direct title (Entry 2)
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [editedTitle, setEditedTitle] = useState('');
  const [editedPromise, setEditedPromise] = useState('');
  const [directTitle, setDirectTitle] = useState('');
  const [directPromise, setDirectPromise] = useState('');
  const [directMaterialsOpen, setDirectMaterialsOpen] = useState(false);

  // Persona state
  const methodFile = useRef<HTMLInputElement>(null);
  const [accountDefaultPersona, setAccountDefaultPersona] = useState<V3PersonaConfig | null>(null);
  const [personaChoice, setPersonaChoice] = useState<V3PersonaChoice>('default');
  const [savingPersona, setSavingPersona] = useState(false);

  // Operation state & stable requestId refs for idempotent retry
  const [busyStage, setBusyStage] = useState<'idle' | 'prepare' | 'titles' | 'write' | 'restrict'>('idle');
  const [notice, setNotice] = useState(() =>
    prefilledMaterials.length > 0
      ? `已从素材库带入 ${prefilledMaterials.length} 篇参考素材，可补充选题方向后直接生成标题。`
      : '',
  );
  const [error, setError] = useState('');
  const lastTitleReq = useRef<{ key: string; requestId: string } | null>(null);
  const lastWriteReq = useRef<{ key: string; requestId: string } | null>(null);

  const activeLlm = snapshot.status === 'ready' ? snapshot.data.config.settings.llmDefault : undefined;
  const activeProviderKey = providerOutboundKey(activeLlm?.provider);

  const loadSupportingData = useCallback(
    async (signal: AbortSignal) => {
      try {
        const voice = await v3PersonaRead(rpc, accountId, signal);
        if (!signal.aborted) setAccountDefaultPersona(voice);
      } catch {
        /* non-blocking */
      }
      try {
        const list = await v3DeliveryList(rpc, accountId, signal);
        if (!signal.aborted) setManuscripts(list.items);
      } catch {
        if (!signal.aborted) setManuscripts([]);
      }
      try {
        const lib = await rpc.call<LibraryList>('library/list', { account_id: accountId }, signal);
        if (!signal.aborted) setLibraryList(lib);
      } catch {
        /* non-blocking */
      }
      try {
        const topics = await rpc.call<TopicList>('topic/list', { account_id: accountId }, signal);
        if (!signal.aborted) setTopicList(topics);
      } catch {
        /* non-blocking */
      }
    },
    [rpc, accountId],
  );

  // Initial load & optional restore of stored session via v3/read (zero model calls)
  useEffect(() => {
    const controller = new AbortController();
    void loadSupportingData(controller.signal);


    setRestoring(Boolean(existingId));
    if (existingId) {
      void flushSessionDrafts(accountId,existingId).then(()=>v3Read(rpc, { account_id: accountId, sessionId: existingId }, controller.signal))
        .then((loaded) => {
          if (controller.signal.aborted || !loaded || typeof loaded.revision !== 'number' || !Array.isArray(loaded.coverage)) return;
          setSessionId(loaded.sessionId);
          setSession(loaded);
          initialWriter.current.revision=loaded.draftRevision ?? 0;
          writeStoredSessionId(accountId,loaded.sessionId);
          setTopic(loaded.topic);
          setMaterials(fromSessionMaterials(loaded.materials, loaded.coverage));
          setMaterialsDirty(false);
          if (loaded.titles?.recommendations.length) {
            const firstId = loaded.titles.recommendations[0].candidateId;
            const hit = loaded.titles.candidates.find((c) => c.id === firstId) ?? loaded.titles.candidates[0];
            if (hit) {
              setSelectedCandidateId(hit.id);
              setEditedTitle(hit.text);
              setEditedPromise(hit.promise);
            }
          }
          const draft=loaded.resumeDraft;
          if(draft){
            setEntry(draft.entry);setTopic(draft.topic);
            setMaterials(fromSessionMaterials(draft.materials,loaded.draftCoverage ?? loaded.coverage));
            setMaterialsDirty(JSON.stringify(draft.materials)!==JSON.stringify(loaded.materials));
            setDirectTitle(draft.directTitle);setDirectPromise(draft.directPromise);setPersonaChoice(draft.personaChoice);
            setSelectedCandidateId(draft.selectedCandidateId);setEditedTitle(draft.editedTitle);setEditedPromise(draft.editedPromise);
            checkpoint.current=JSON.stringify([loaded.sessionId,loaded.revision,draft]);
          } else {
            const attempt=loaded.attempts.at(-1);
            if (attempt?.kind === 'write' && attempt.title) {
              if (loaded.titles) {
                const picked = loaded.titles.candidates.find(c => c.text === attempt.title && c.promise === attempt.promise);
                setEntry('materials');
                setSelectedCandidateId(picked?.id ?? '');
                setEditedTitle(attempt.title);
                setEditedPromise(attempt.promise ?? '');
              } else {
                setEntry('title');setDirectTitle(attempt.title);setDirectPromise(attempt.promise ?? '');
              }
              if (attempt.persona) setPersonaChoice(attempt.persona);
            }
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setRestoreFailed(true);
            setError('无法恢复上次创作会话，请先核对账号与素材权限。需要另写一篇时可新建空白会话。');
          }
        }).finally(() => { if (!controller.signal.aborted) setRestoring(false); });
    }

    return () => controller.abort();
  }, [rpc, accountId, existingId, loadSupportingData]);

  const awaitingRequest = session?.attempts.at(-1)?.status === 'running';
  // A transport interruption can return control to the editor before the host model job ends.
  useEffect(() => {
    if (!awaitingRequest || busyStage !== 'idle') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function readResult() {
      try {
        const current = await v3Read(rpc, {account_id: accountId, sessionId}, controller.signal);
        if (controller.signal.aborted) return;
        const attempt = current.attempts.at(-1);
        if (attempt?.status !== 'running') {
          setSession(current);
          setError(attempt?.error ?? '');
          setNotice('');
          if (attempt?.status === 'succeeded') {
            if (current.articleId) {
              navigate({kind:'article', id:current.articleId});
            } else if (current.titles) {
              const picked = current.titles.candidates.find(c => c.id === current.titles?.recommendations[0]?.candidateId)
                ?? current.titles.candidates[0];
              if (picked) {setSelectedCandidateId(picked.id);setEditedTitle(picked.text);setEditedPromise(picked.promise);}
              setNotice('已取回本次标题生成结果。');
            }
          }
          return;
        }
      } catch {
        if (!controller.signal.aborted) setNotice('暂时无法读取模型任务状态，恢复连接后将继续核对。');
      }
      if (!controller.signal.aborted) timer = setTimeout(readResult, 3000);
    }
    setNotice('正在读取已有模型任务的结果…');
    void readResult();
    return () => {controller.abort();clearTimeout(timer);};
  }, [awaitingRequest,busyStage,accountId,sessionId,rpc,navigate]);

  useEffect(()=>{
    if(restoring || restoreFailed || busyStage!=='idle' || awaitingRequest || session?.articleId || entry==='manuscript')return;
    if(!session && !topic.trim() && !directTitle.trim() && !directPromise.trim() && !materials.length && !checkpoint.current)return;
    try {
      const fields={entry,topic,materials:toV3MaterialInputs(materials),selectedCandidateId,editedTitle,editedPromise,directTitle,directPromise,personaChoice};
      // A model attempt binds its inputs. Save source edits under a new ID
      // before they can replace the original session's review checkpoint.
      if(session?.attempts.length && materialsDirty && !sameInputs(session,topic,fields.materials)){
        setSessionId(crypto.randomUUID());setSession(null);checkpoint.current='';
        setSelectedCandidateId('');setEditedTitle('');setEditedPromise('');
        lastTitleReq.current=null;lastWriteReq.current=null;
        setNotice('已基于调整后的素材新建会话，原会话可从全部稿件继续。');
        return;
      }
      const revision=session?.revision ?? 0;
      const fingerprint=JSON.stringify([sessionId,revision,fields]);
      if(fingerprint===checkpoint.current)return;
      checkpoint.current=fingerprint;
      writer.schedule(revision,fields,err=>setError(errorMessage(err)));
      writeStoredSessionId(accountId,sessionId);
    } catch(err){setError(errorMessage(err));}
  },[restoring,restoreFailed,busyStage,awaitingRequest,session,entry,topic,materials,materialsDirty,selectedCandidateId,editedTitle,editedPromise,directTitle,directPromise,personaChoice,sessionId,writer,accountId]);
  useEffect(()=>{
    const flush=()=>{void writer.flush().catch(err=>setError(errorMessage(err)));};
    const onHidden=()=>{if(document.visibilityState==='hidden')flush();};
    const onClose=(event:BeforeUnloadEvent)=>{if(writer.unsaved){flush();event.preventDefault();event.returnValue='';}};
    window.addEventListener('pagehide',flush);
    window.addEventListener('beforeunload',onClose);
    document.addEventListener('visibilitychange',onHidden);
    return ()=>{
      window.removeEventListener('pagehide',flush);
      window.removeEventListener('beforeunload',onClose);
      document.removeEventListener('visibilitychange',onHidden);
      flush();
    };
  },[writer]);

  function startFreshSession(keepMaterials = false) {
    const nextId = crypto.randomUUID();
    void writer.flush().catch(err=>setError(errorMessage(err)));
    checkpoint.current='';setRestoreFailed(false);setSavedProgress(undefined);
    setDirectTitle('');setDirectPromise('');setPersonaChoice('default');
    setSessionId(nextId);
    setSession(null);
    writeStoredSessionId(accountId, null);
    if (!keepMaterials) {
      setMaterials([]);
      setTopic('');
    }
    setMaterialsDirty(keepMaterials);
    setSelectedCandidateId('');
    setEditedTitle('');
    setEditedPromise('');
    setError('');
    setNotice(keepMaterials ? '已保留已选素材并新建空白创作会话。' : '已新建空白创作会话。');
    lastTitleReq.current = null;
    lastWriteReq.current = null;
  }

  function addDraftMaterial(item: DraftMaterialItem) {
    setMaterials((prev) => [...prev, item]);
    setMaterialsDirty(true);
    setError('');
  }

  function moveMaterial(index: number, delta: -1 | 1) {
    setMaterials((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
    setMaterialsDirty(true);
  }

  function removeMaterial(uid: string) {
    setMaterials((prev) => prev.filter((m) => m.uid !== uid));
    setMaterialsDirty(true);
  }

  function updateMaterial(uid: string, patch: Partial<DraftMaterialItem>) {
    setMaterials((prev) => prev.map((m) => (m.uid === uid ? { ...m, ...patch } : m)));
    setMaterialsDirty(true);
  }

  async function handleFileUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setError('');
    const added: DraftMaterialItem[] = [];
    try {
      for (const file of Array.from(files)) {
        if (file.size > 2 * 1024 * 1024) {
          throw new Error(`《${file.name}》超过 2 MiB 上限，请先拆分或选段导入。`);
        }
        const text = decodeManuscript(new Uint8Array(await file.arrayBuffer()));
        if (!text.trim()) throw new Error(`《${file.name}》正文为空。`);
        added.push({
          uid: crypto.randomUUID(),
          kind: 'markdown',
          id: crypto.randomUUID(),
          version: 1,
          label: file.name,
          text,
          totalChars: text.length,
          rights: defaultInlineRights(),
          rangeEnabled: false,
          rangeFrom: '0',
          rangeTo: String(text.length),
        });
      }
      setMaterials((prev) => [...prev, ...added]);
      setMaterialsDirty(true);
      setNotice(`已按选择顺序加入 ${added.length} 份本地文稿，请核对每份素材的外发授权。`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function commitPaste() {
    if (!pasteText.trim()) {
      setError('请粘贴参考素材正文。');
      return;
    }
    const label =
      pasteLabel.trim() ||
      pasteText
        .trim()
        .split(/\r?\n/)[0]
        .replace(/^#+\s*/, '')
        .slice(0, 48) ||
      `粘贴素材 ${materials.length + 1}`;
    addDraftMaterial({
      uid: crypto.randomUUID(),
      kind: 'paste',
      id: crypto.randomUUID(),
      version: 1,
      label,
      text: pasteText,
      totalChars: pasteText.length,
      rights: { ...pasteRights },
      rangeEnabled: false,
      rangeFrom: '0',
      rangeTo: String(pasteText.length),
    });
    setPasteLabel('');
    setPasteText('');
    setPasteOpen(false);
    setNotice(`已加入粘贴素材「${label}」（${pasteText.length} 字）。`);
  }

  function addLibraryItem(item: LibraryItem) {
    if (!item.latestVersion) {
      setError(`《${item.title}》尚未同步可用版本，请先在资料库读取。`);
      return;
    }
    addDraftMaterial({
      uid: crypto.randomUUID(),
      kind: 'library',
      id: item.id,
      version: item.latestVersion,
      label: item.title,
      rights: item.rights,
      rangeEnabled: false,
      rangeFrom: '0',
      rangeTo: '',
    });
    setNotice(`已引用资料库素材「${item.title}」v${item.latestVersion}。`);
  }

  function grantActiveProviderForInline() {
    if (!activeProviderKey) return;
    setMaterials((prev) =>
      prev.map((m) =>
        m.kind === 'paste' || m.kind === 'markdown'
          ? {
              ...m,
              rights: {
                ...(m.rights ?? defaultInlineRights()),
                [activeProviderKey]: true,
              },
            }
          : m,
      ),
    );
    setMaterialsDirty(true);
    setNotice(
      `已按您的显式确认，为当前粘贴/本地文件素材勾选 ${activeProviderKey === 'deepseek' ? 'DeepSeek' : 'OpenAI'} 外发授权。`,
    );
  }

  async function tightenInlineRights(item: DraftMaterialItem, nextRights: LibraryRights) {
    // If session already exists and includes this material without dirty edits, use v3/restrictMaterial
    const inSession =
      session &&
      !materialsDirty &&
      session.materials.some((m) => (m.kind === 'paste' || m.kind === 'markdown') && m.id === item.id);
    if (!inSession || !session) {
      updateMaterial(item.uid, { rights: nextRights });
      return;
    }
    // Check if strictly tightening (no false -> true transition)
    const oldRights = item.rights ?? defaultInlineRights();
    const expanding = (Object.keys(nextRights) as (keyof LibraryRights)[]).some(
      (k) => Boolean(nextRights[k]) && !oldRights[k],
    );
    if (expanding) {
      updateMaterial(item.uid, { rights: nextRights });
      return;
    }
    setBusyStage('restrict');
    setError('');
    try {
      const res = await v3RestrictMaterial(rpc, {
        account_id: accountId,
        sessionId: session.sessionId,
        revision: session.revision,
        materialId: item.id,
        rights: nextRights,
      });
      setNotice(`已收紧《${item.label}》的授权（会话修订 r${res.revision}）。`);
      try {
        const refreshed = await v3Read(rpc, { account_id: accountId, sessionId: session.sessionId });
        setSession(refreshed);
        setMaterials(fromSessionMaterials(refreshed.materials, refreshed.coverage));
        setMaterialsDirty(false);
      } catch (readErr) {
        // E.g. local=false now blocks reading the session — show exact host message cleanly!
        setSession(null);
        setError(errorMessage(readErr));
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyStage('idle');
    }
  }

  async function ensurePrepared(explicitTopic: string, explicitMaterials: DraftMaterialItem[]): Promise<V3SessionView> {
    await writer.flush();
    const inputs = toV3MaterialInputs(explicitMaterials);
    // If the existing session already has model attempts or an article, fork a fresh sessionId when input changes
    const unchanged=session && sameInputs(session,explicitTopic,inputs);
    const mustFork = !session || (session.attempts.length > 0 && !unchanged);
    if (unchanged && session.revision>0) {
      return session;
    }
    const targetSessionId = !session ? sessionId : mustFork ? crypto.randomUUID() : session.sessionId;
    const targetRevision = mustFork ? 0 : session.revision;
    const prepared = await v3Prepare(rpc, {
      account_id: accountId,
      sessionId: targetSessionId,
      revision: targetRevision,
      topic: explicitTopic.trim(),
      materials: inputs,
    });
    setSessionId(prepared.sessionId);
    setSession(prepared);
    writeStoredSessionId(accountId, prepared.sessionId);
    setMaterials(fromSessionMaterials(prepared.materials, prepared.coverage));
    setMaterialsDirty(false);
    if (mustFork && session && session.attempts.length > 0) {
      setNotice('已基于调整后的素材与选段创建新写作会话，原会话历史保持不变。');
    }
    return prepared;
  }

  async function handlePrepareOnly() {
    setBusyStage('prepare');
    setError('');
    setNotice('');
    try {
      const prepared = await ensurePrepared(topic, materials);
      setNotice(
        `素材已校验就绪：共 ${prepared.coverage.length} 份素材，合计 ${prepared.totalChars.toLocaleString('zh-Hans-CN')} 字（修订 r${prepared.revision}）。`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyStage('idle');
    }
  }

  async function handleGenerateTitles() {
    if (!topic.trim() && materials.length === 0) {
      setError('生成标题前，请先粘贴/上传至少一份参考素材或填写主题方向。');
      return;
    }
    setBusyStage('titles');
    setError('');
    setNotice('');
    let submittedSessionId = sessionId;
    try {
      const prepared = await ensurePrepared(topic, materials);
      submittedSessionId = prepared.sessionId;
      const previous = prepared.attempts.find(a => a.requestId === lastTitleReq.current?.requestId);
      const revision = previous && previous.status !== 'interrupted' && previous.status !== 'failed' ? previous.inputRevision : prepared.revision;
      const reqKey = `${prepared.sessionId}:${revision}:titles`;
      const requestId =
        lastTitleReq.current?.key === reqKey ? lastTitleReq.current.requestId : crypto.randomUUID();
      lastTitleReq.current = { key: reqKey, requestId };

      const result = await v3GenerateTitles(rpc, {
        account_id: accountId,
        sessionId: prepared.sessionId,
        revision,
        requestId,
      });
      setSession(result);
      lastTitleReq.current = null;
      const recorded = result.attempts.find(a => a.requestId === requestId);
      if (recorded && recorded.status !== 'succeeded') throw new Error(recorded.error || '请查看已有标题任务的状态，再决定是否重新生成。');
      if (result.titles?.candidates.length) {
        const topId = result.titles.recommendations[0]?.candidateId ?? result.titles.candidates[0].id;
        const picked = result.titles.candidates.find((c) => c.id === topId) ?? result.titles.candidates[0];
        setSelectedCandidateId(picked.id);
        setEditedTitle(picked.text);
        setEditedPromise(picked.promise);
      }
      setNotice(
        `已生成 ${result.titles?.candidates.length ?? 0} 个标题候选、Top ${result.titles?.recommendations.length ?? 0} 推荐与 ${result.titles?.ab.length ?? 0} 组 A/B 建议。`,
      );
    } catch (err) {
      setError(errorMessage(err));
      // Best-effort readback of attempts on failure/interruption
      if (submittedSessionId) {
        try {
          const latest = await v3Read(rpc, { account_id: accountId, sessionId: submittedSessionId });
          setSession(latest);
        } catch { /* Keep the original error and request ID for replay. */ }
      }
    } finally {
      setBusyStage('idle');
    }
  }

  async function executeWrite(
    selection: V3Selection,
    writeTopic: string,
    writeMaterials: DraftMaterialItem[],
  ) {
    setBusyStage('write');
    setError('');
    setNotice('');
    let submittedSessionId = sessionId;
    try {
      const prepared = await ensurePrepared(writeTopic, writeMaterials);
      submittedSessionId = prepared.sessionId;
      if (prepared.articleId) {
        const completed = prepared.attempts.findLast(a => a.kind === 'write' && a.status === 'succeeded');
        const selectedTitle = selection.kind === 'custom' ? selection.title : prepared.titles?.candidates.find(c => c.id === selection.candidateId)?.text;
        const selectedPromise = selection.kind === 'custom' ? selection.promise || selection.title : prepared.titles?.candidates.find(c => c.id === selection.candidateId)?.promise;
        if (completed?.title !== selectedTitle || completed?.promise !== selectedPromise) {
          throw new Error('本次会话已成稿。要使用其他标题或核心承诺，请先新建创作会话。');
        }
        await refreshSnapshot();
        navigate({ kind: 'article', id: prepared.articleId });
        return;
      }
      const actionKey = JSON.stringify([selection,personaChoice]);
      const previous = prepared.attempts.find(a => a.requestId === lastWriteReq.current?.requestId);
      const retrying = previous && previous.status !== 'interrupted' && previous.status !== 'failed' && lastWriteReq.current?.key === `${prepared.sessionId}:${previous.inputRevision}:${actionKey}`;
      const revision = retrying ? previous.inputRevision : prepared.revision;
      const reqKey = `${prepared.sessionId}:${revision}:${actionKey}`;
      const requestId =
        lastWriteReq.current?.key === reqKey ? lastWriteReq.current.requestId : crypto.randomUUID();
      lastWriteReq.current = { key: reqKey, requestId };

      const written = await v3WriteBody(rpc, {
        account_id: accountId,
        sessionId: prepared.sessionId,
        revision,
        requestId,
        selection,
        persona: personaChoice,
      });
      setSession(written);
      lastWriteReq.current = null;
      if (!written.articleId) throw new Error(written.attempts.find(a => a.requestId === requestId)?.error || '请查看已有正文任务的状态，再决定是否重新生成。');
      await refreshSnapshot();
      if (written.articleId) {
        toast.push({
          kind: 'success',
          title: '文章已成稿',
          detail: '已直接打开 V2 编辑器，可立即人工精修、AI 选区改写或进入待审稿排版。',
        });
        navigate({ kind: 'article', id: written.articleId });
      }
    } catch (err) {
      setError(errorMessage(err));
      if (submittedSessionId) {
        try {
          const latest = await v3Read(rpc, { account_id: accountId, sessionId: submittedSessionId });
          setSession(latest);
        } catch { /* Keep the original error and request ID for replay. */ }
      }
    } finally {
      setBusyStage('idle');
    }
  }

  async function changeMethods(selection: File | string) {
    if (!accountDefaultPersona || savingPersona || busy) return;
    setSavingPersona(true);
    setError('');
    try {
      const base = {account_id:accountId, revision:accountDefaultPersona.revision};
      if (typeof selection !== 'string' && selection.size > maxMethodBytes) throw Error('方法包超过 192 KB');
      const next = typeof selection === 'string'
        ? await rpc.call<V3PersonaConfig>('v3/methods/select',{...base,key:selection})
        : await rpc.call<V3PersonaConfig>('v3/methods/import',{...base,json:await selection.text()});
      setAccountDefaultPersona(next);
      setPersonaChoice('default');
      setNotice('当前账号已启用所选方法，后续生成时生效。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingPersona(false);
    }
  }

  async function handleSaveDefaultPersona(voice: V3VoiceMode) {
    if (!accountDefaultPersona || savingPersona) return;
    setSavingPersona(true);
    setError('');
    try {
      const next = await v3PersonaSave(rpc, {
        account_id: accountId,
        revision: accountDefaultPersona.revision,
        persona: voice,
      });
      setAccountDefaultPersona(next);
      setPersonaChoice('default');
      setNotice(`已更新当前账号默认人设。`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingPersona(false);
    }
  }

  function pickCandidate(candidate: TitleCandidate) {
    setSelectedCandidateId(candidate.id);
    setEditedTitle(candidate.text);
    setEditedPromise(candidate.promise);
  }

  const inlineMissingActiveAuth = useMemo(() => {
    if (!activeProviderKey) return [];
    return materials.filter(
      (m) => (m.kind === 'paste' || m.kind === 'markdown') && !m.rights?.[activeProviderKey],
    );
  }, [materials, activeProviderKey]);

  const filteredManuscripts = useMemo(() => {
    const rows = manuscripts ?? [];
    const q = manuscriptQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => row.title.toLowerCase().includes(q) || row.id.toLowerCase().includes(q));
  }, [manuscripts, manuscriptQuery]);

  const busy = restoring || busyStage !== 'idle' || awaitingRequest;

  const materialBuilderBlock = (
    <div className="v3-material-builder" data-testid="v3-material-builder">
      <div className="v3-toolbar">
        <label className="v3-file-label" data-testid="v3-upload-md-label">
          <Icon name="folder" size={16} />
          <span>选择本地 Markdown / TXT</span>
          <input
            type="file"
            accept=".md,.markdown,.txt"
            multiple
            disabled={busy}
            data-testid="v3-upload-md-input"
            onChange={(e) => {
              void handleFileUpload(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
        <StudioButton disabled={busy} onClick={() => setPasteOpen((v) => !v)}>
          {pasteOpen ? '收起粘贴框' : '粘贴参考正文'}
        </StudioButton>
        <StudioButton
          disabled={busy}
          onClick={() => setPickerTab((v) => (v === 'library' ? 'none' : 'library'))}
        >
          从资料库选择{libraryList ? `（${libraryList.items.length}）` : ''}
        </StudioButton>
        <StudioButton
          disabled={busy}
          onClick={() => setPickerTab((v) => (v === 'topic' ? 'none' : 'topic'))}
        >
          从选题池带入{topicList ? `（${topicList.items.length}）` : ''}
        </StudioButton>
      </div>

      {pasteOpen && (
        <div className="v3-paste-box" data-testid="v3-paste-panel">
          <label className="v3-field">
            <span>素材标题（便于追踪来源与覆盖区间）</span>
            <input
              type="text"
              maxLength={256}
              disabled={busy}
              data-testid="v3-paste-label"
              value={pasteLabel}
              onChange={(e) => setPasteLabel(e.target.value)}
              placeholder="例如：参考文章一 / 行业报告摘要"
            />
          </label>
          <label className="v3-field">
            <span>参考素材全文</span>
            <textarea
              rows={5}
              disabled={busy}
              data-testid="v3-paste-text"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="直接粘贴完整参考正文；系统按全文或所选区间完整读取，不静默截断。"
            />
          </label>
          <div className="v3-rights-row">
            <strong>显式授权：</strong>
            <label>
              <input
                type="checkbox"
                checked={pasteRights.local}
                onChange={(e) => setPasteRights((r) => ({ ...r, local: e.target.checked }))}
              />
              本机使用
            </label>
            <label>
              <input
                type="checkbox"
                data-testid="v3-paste-right-deepseek"
                checked={pasteRights.deepseek}
                onChange={(e) => setPasteRights((r) => ({ ...r, deepseek: e.target.checked }))}
              />
              允许发送 DeepSeek
            </label>
            <label>
              <input
                type="checkbox"
                data-testid="v3-paste-right-openai"
                checked={pasteRights.openai}
                onChange={(e) => setPasteRights((r) => ({ ...r, openai: e.target.checked }))}
              />
              允许发送 OpenAI
            </label>
            <label>
              <input
                type="checkbox"
                checked={pasteRights.quote}
                onChange={(e) => setPasteRights((r) => ({ ...r, quote: e.target.checked }))}
              />
              允许直接引用
            </label>
            <label>
              <input
                type="checkbox"
                checked={pasteRights.visual}
                onChange={(e) => setPasteRights((r) => ({ ...r, visual: e.target.checked }))}
              />
              允许配图排版
            </label>
          </div>
          <div className="v3-toolbar">
            <StudioButton primary disabled={busy} onClick={commitPaste}>
              加入素材清单
            </StudioButton>
            <StudioButton disabled={busy} onClick={() => setPasteOpen(false)}>
              取消
            </StudioButton>
          </div>
        </div>
      )}

      {pickerTab === 'library' && (
        <div className="v3-picker-panel" data-testid="v3-library-picker">
          <div className="v3-card__head">
            <strong>当前账号资料库（{libraryList?.items.length ?? 0} 份）</strong>
            <StudioButton onClick={() => navigate({ kind: 'library' })}>前往资料库导入或调整授权</StudioButton>
          </div>
          <div className="v3-picker-list">
            {(libraryList?.items ?? []).length === 0 ? (
              <p className="v3-muted">当前账号资料库暂无素材，可直接上方上传 Markdown 或前往资料库导入整个目录。</p>
            ) : (
              libraryList!.items.map((item) => (
                <div key={item.id} className="v3-picker-row">
                  <div className="v3-picker-row__info">
                    <strong>{item.title}</strong>
                    <span className="v3-muted">
                      v{item.latestVersion} · {rightsSummary(item.rights)}
                    </span>
                  </div>
                  <StudioButton
                    disabled={busy || !item.latestVersion}
                    onClick={() => addLibraryItem(item)}
                  >
                    加入
                  </StudioButton>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {pickerTab === 'topic' && (
        <div className="v3-picker-panel" data-testid="v3-topic-picker">
          <div className="v3-card__head">
            <strong>当前账号选题池（{topicList?.items.length ?? 0} 条）</strong>
            <StudioButton onClick={() => navigate({ kind: 'topic-center' })}>前往选题中心</StudioButton>
          </div>
          <div className="v3-picker-list">
            {(topicList?.items ?? []).length === 0 ? (
              <p className="v3-muted">当前账号暂无已存选题。</p>
            ) : (
              topicList!.items.map((item) => (
                <div key={item.id} className="v3-picker-row">
                  <div className="v3-picker-row__info">
                    <strong>{item.fields.title}</strong>
                    <span className="v3-muted">
                      修订 r{item.revision} · 关联资料 {item.refs.length} 份
                    </span>
                  </div>
                  <StudioButton
                    disabled={busy}
                    onClick={() => {
                      addDraftMaterial({
                        uid: crypto.randomUUID(),
                        kind: 'topic',
                        id: item.id,
                        version: item.revision,
                        label: item.fields.title,
                        rangeEnabled: false,
                        rangeFrom: '0',
                        rangeTo: '',
                      });
                      if (!topic.trim()) setTopic(item.fields.title);
                      setNotice(`已带入选题「${item.fields.title}」。`);
                    }}
                  >
                    带入
                  </StudioButton>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {inlineMissingActiveAuth.length > 0 && activeProviderKey && (
        <div className="v3-alert v3-alert--warn" role="status" data-testid="v3-outbound-auth-notice">
          <div>
            <strong>有 {inlineMissingActiveAuth.length} 份粘贴/本地素材尚未勾选当前文本模型（{activeLlm?.provider}）的外发授权</strong>
            <p className="v3-muted">
              未授权外发的素材会被宿主拒绝送入模型；您可以逐篇勾选，或明确确认统一授权。
            </p>
          </div>
          <StudioButton disabled={busy} onClick={grantActiveProviderForInline}>
            我确认授权发送至 {activeProviderKey === 'deepseek' ? 'DeepSeek' : 'OpenAI'}
          </StudioButton>
        </div>
      )}

      {materials.length > 0 && (
        <div className="v3-material-list" data-testid="v3-material-list">
          {materials.map((item, idx) => {
            const isInline = item.kind === 'paste' || item.kind === 'markdown';
            const rights = item.rights;
            return (
              <div key={item.uid} className="v3-material-item" data-testid={`v3-material-item-${idx}`}>
                <div className="v3-material-item__head">
                  <div className="v3-material-item__title">
                    <span className="v3-pill v3-pill--brand">#{idx + 1}</span>
                    <strong>{item.label}</strong>
                    <span className="v3-pill">
                      {item.kind === 'paste'
                        ? '粘贴正文'
                        : item.kind === 'markdown'
                          ? '本地文稿'
                          : item.kind === 'library'
                            ? `资料库 v${item.version}`
                            : `选题 r${item.version}`}
                    </span>
                    {item.totalChars !== undefined && (
                      <span className="v3-muted">全文 {item.totalChars.toLocaleString('zh-Hans-CN')} 字</span>
                    )}
                  </div>
                  <div className="v3-material-item__actions">
                    <StudioButton disabled={busy || idx === 0} onClick={() => moveMaterial(idx, -1)}>
                      上移
                    </StudioButton>
                    <StudioButton
                      disabled={busy || idx === materials.length - 1}
                      onClick={() => moveMaterial(idx, 1)}
                    >
                      下移
                    </StudioButton>
                    <StudioButton disabled={busy} onClick={() => removeMaterial(item.uid)}>
                      移除
                    </StudioButton>
                  </div>
                </div>

                {isInline && rights && (
                  <div className="v3-rights-row">
                    <span className="v3-muted">授权：</span>
                    {(
                      [
                        ['local', '本机'],
                        ['deepseek', 'DeepSeek'],
                        ['openai', 'OpenAI'],
                        ['quote', '可引用'],
                        ['visual', '可排版'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={Boolean(rights[key])}
                          onChange={(e) => {
                            const next: LibraryRights = { ...rights, [key]: e.target.checked };
                            void tightenInlineRights(item, next);
                          }}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}

                {item.kind === 'library' && rights && (
                  <div className="v3-rights-row">
                    <span className="v3-muted">资料库授权：{rightsSummary(rights)}</span>
                    <StudioButton onClick={() => navigate({ kind: 'library' })}>
                      在资料库调整授权
                    </StudioButton>
                  </div>
                )}

                {item.kind !== 'topic' && (
                  <div className="v3-range-row">
                    <label>
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={item.rangeEnabled}
                        onChange={(e) =>
                          updateMaterial(item.uid, {
                            rangeEnabled: e.target.checked,
                            rangeFrom: item.rangeFrom || '0',
                            rangeTo: item.rangeTo || String(item.totalChars ?? ''),
                          })
                        }
                      />{' '}
                      仅取部分段落（默认读取全文）
                    </label>
                    {item.rangeEnabled && (
                      <>
                        <span>起始</span>
                        <input
                          type="number"
                          min={0}
                          disabled={busy}
                          aria-label={`${item.label} 选段起始位置`}
                          value={item.rangeFrom}
                          onChange={(e) => updateMaterial(item.uid, { rangeFrom: e.target.value })}
                        />
                        <span>结束（不含）</span>
                        <input
                          type="number"
                          min={1}
                          disabled={busy}
                          aria-label={`${item.label} 选段结束位置`}
                          value={item.rangeTo}
                          onChange={(e) => updateMaterial(item.uid, { rangeTo: e.target.value })}
                        />
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="v3-page" data-testid="v3-creation-workspace">
      <header className="v3-hero v3-hero--slim">
        <div className="v3-hero__actions">
          {accountDefaultPersona?.methods && <>
            <select aria-label="当前账号写作方法" className="v3-pill" style={{maxWidth:210}}
              value={accountDefaultPersona.methods.active} disabled={busy || savingPersona}
              onChange={event=>void changeMethods(event.target.value)}>
              {accountDefaultPersona.methods.choices.map(item=>
                <option key={item.key} value={item.key}>{item.name} · {item.key.split('@')[1]}</option>)}
            </select>
            <input type="file" hidden ref={methodFile} accept=".json" aria-label="本地写作方法包"
              onChange={event=>{
                const file=event.currentTarget.files?.[0];
                event.currentTarget.value='';
                if(file) void changeMethods(file);
              }}/>
            <StudioButton disabled={busy || savingPersona} onClick={()=>methodFile.current?.click()}>
              导入方法包
            </StudioButton>
          </>}
          {activeLlm?.provider && activeLlm?.model ? (
            <span className="v3-pill v3-pill--brand">
              当前模型：{activeLlm.provider} / {activeLlm.model}
            </span>
          ) : (
            <StudioButton onClick={() => navigate({ kind: 'settings', section: 'llm' })}>
              文本模型未配置 · 去设置
            </StudioButton>
          )}
        </div>
        <div className="v3-hero__actions">
          {draftSaved!==null && !session?.articleId && entry!=='manuscript' && <small role="status">{draftSaved ? '进度已保存' : '进度待保存'}</small>}
          <StudioButton disabled={busy} onClick={() => startFreshSession(false)}>
            新建空白会话
          </StudioButton>
        </div>
      </header>

      <nav className="v3-entries" aria-label="选择创作入口">
        <button
          type="button"
          className={entry === 'materials' ? 'v3-entry-btn v3-entry-btn--active' : 'v3-entry-btn'}
          aria-pressed={entry === 'materials'}
          data-testid="v3-entry-materials"
          onClick={() => setEntry('materials')}
        >
          <span className="v3-entry-btn__icon">
            <Icon name="inbox" size={16} />
          </span>
          <div>
            <strong>1. 从素材开始</strong>
            <span>上传 Markdown、粘贴全文或引用资料库 → 生成 15 个标题 → 选定直接成稿</span>
          </div>
        </button>

        <button
          type="button"
          className={entry === 'title' ? 'v3-entry-btn v3-entry-btn--active' : 'v3-entry-btn'}
          aria-pressed={entry === 'title'}
          data-testid="v3-entry-title"
          onClick={() => setEntry('title')}
        >
          <span className="v3-entry-btn__icon">
            <Icon name="pen-line" size={16} />
          </span>
          <div>
            <strong>2. 已有标题直接写作</strong>
            <span>跳过标题生成，填入已有标题与可选人设，直接开始写约 1600 字正文</span>
          </div>
        </button>

        <button
          type="button"
          className={entry === 'manuscript' ? 'v3-entry-btn v3-entry-btn--active' : 'v3-entry-btn'}
          aria-pressed={entry === 'manuscript'}
          data-testid="v3-entry-manuscript"
          onClick={() => setEntry('manuscript')}
        >
          <span className="v3-entry-btn__icon">
            <Icon name="layout-template" size={16} />
          </span>
          <div>
            <strong>3. 已有母稿直接排版</strong>
            <span>从当前账号已有稿件或导入本地母稿，直接进入精修或待审稿排版交付</span>
          </div>
        </button>
      </nav>

      {error && (
        <div role="alert" className="v3-alert v3-alert--err" data-testid="v3-error-banner">
          <div>
            <strong>操作未完成</strong>
            <div>{error}</div>
          </div>
          <div className="v3-toolbar">
            {error.includes('max-tokens') && session?.attempts.at(-1)?.kind === 'write' && !session.articleId && entry !== 'manuscript' ? (
              <StudioButton disabled={busy} onClick={() => writeButton.current?.focus()}>返回正文生成</StudioButton>
            ) : session?.attempts.length ? (
              <StudioButton
                disabled={busy}
                onClick={() => startFreshSession(true)}
              >
                保留素材并新建会话
              </StudioButton>
            ) : null}
            <StudioButton onClick={() => setError('')}>知道了</StudioButton>
          </div>
        </div>
      )}

      {notice && (
        <div role="status" className="v3-alert v3-alert--ok" data-testid="v3-notice-banner">
          <span>{notice}</span>
        </div>
      )}

      {entry === 'materials' && (
        <>
          <section className="v3-card" aria-label="参考素材与写作方向">
            <header className="v3-card__head">
              <div>
                <h2>导入参考素材</h2>
                <p className="v3-muted">
                  支持多篇本地 Markdown / 粘贴正文 / 资料库 / 选题池按顺序组合，完整进入标题与正文模型请求，无隐藏截断。
                </p>
              </div>
              {session && (
                <span className="v3-pill" data-testid="v3-session-meta">
                  会话 r{session.revision} · 已校验 {(session.totalChars ?? 0).toLocaleString('zh-Hans-CN')} 字
                </span>
              )}
            </header>

            <label className="v3-field">
              <span>写作主题或切入方向（可选，纯素材起稿可留空）</span>
              <input
                type="text"
                maxLength={4000}
                disabled={busy}
                data-testid="v3-topic-input"
                value={topic}
                onChange={(e) => {
                  setTopic(e.target.value);
                  setMaterialsDirty(true);
                }}
                placeholder="例如：给第一次装订手册的读者，讲清楚试印时应检查哪三项"
              />
            </label>

            {materialBuilderBlock}

            <div className="v3-toolbar" style={{ justifyContent: 'space-between', paddingTop: 6 }}>
              <div className="v3-toolbar">
                <StudioButton disabled={busy} onClick={() => void handlePrepareOnly()}>
                  {busyStage === 'prepare' ? '校验中…' : '仅校验素材与覆盖范围'}
                </StudioButton>
                <StudioButton disabled={busy} onClick={() => setEntry('title')}>
                  已有心仪标题？直接去写正文 →
                </StudioButton>
              </div>
              <button
                type="button"
                className="cs-button cs-primary v3-cta-lg"
                data-testid="v3-generate-titles"
                disabled={busy}
                onClick={() => void handleGenerateTitles()}
              >
                <Icon
                  name={busyStage === 'titles' ? 'loader-circle' : 'wand-sparkles'}
                  size={16}
                  className={busyStage === 'titles' ? 'ww-spin' : undefined}
                />
                <span>{busyStage === 'titles' ? '正在按原方法生成 15 个标题…' : '生成 15 个标题候选'}</span>
              </button>
            </div>

            {session && (session.coverage?.length ?? 0) > 0 && (
              <details className="v3-fold" open data-testid="v3-coverage-summary">
                <summary>
                  素材覆盖清单（{session.coverage.length} 份 · 合计 {(session.totalChars ?? 0).toLocaleString('zh-Hans-CN')} 字）
                </summary>
                <table className="v3-coverage-table">
                  <thead>
                    <tr>
                      <th>顺序</th>
                      <th>素材名称</th>
                      <th>纳入范围</th>
                      <th>全文长度</th>
                      <th>指纹</th>
                    </tr>
                  </thead>
                  <tbody>
                    {session.coverage.map((row) => (
                      <tr key={`${row.order}-${row.id}`}>
                        <td>#{row.order}</td>
                        <td>{row.label}</td>
                        <td>
                          [{row.from}, {row.to})
                        </td>
                        <td>{row.totalChars.toLocaleString('zh-Hans-CN')} 字</td>
                        <td>
                          <code>{row.contentHash.slice(0, 10)}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}

            {session && (
              <details className="v3-fold" data-testid="v3-background-brief">
                <summary>
                  后台写作任务书与模型记录（默认折叠 · 目标约 {session.brief.targetCharacters} 字 · 记录 {session.attempts.length} 次）
                </summary>
                <p className="v3-muted" style={{ marginTop: 8 }}>
                  正文方法：{session.brief.writingMethod} · 来源摘要：<code>{session.brief.sourceDigest.slice(0, 14)}</code>
                </p>
                {session.attempts.length > 0 && (
                  <ul className="v3-brief-list">
                    {session.attempts.map((a) => (
                      <li key={a.requestId}>
                        [{a.kind === 'titles' ? '标题' : '正文'}] {a.status} · {a.provider}/{a.model}
                        {a.persona ? ` · 人设 ${a.persona}` : ''}
                        {a.error ? ` · ${a.error}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            )}
          </section>

          {session?.titles && (
            <V3TitleSelector
              writeButton={writeButton}
              titles={session.titles}
              selectedId={selectedCandidateId}
              editedTitle={editedTitle}
              editedPromise={editedPromise}
              onPickCandidate={pickCandidate}
              onChangeTitle={setEditedTitle}
              onChangePromise={setEditedPromise}
              personaChoice={personaChoice}
              onPersonaChange={setPersonaChoice}
              accountDefault={accountDefaultPersona}
              savingDefault={savingPersona}
              onSaveDefault={(voice) => void handleSaveDefaultPersona(voice)}
              writing={busyStage === 'write'}
              writtenArticleId={session.articleId}
              onStartWrite={(selection) => void executeWrite(selection, topic, materials)}
              onOpenArticle={(articleId) => navigate({ kind: 'article', id: articleId })}
            />
          )}
        </>
      )}

      {entry === 'title' && (
        <section className="v3-card" aria-label="已有标题直接写作" data-testid="v3-direct-title-panel">
          <header className="v3-card__head">
            <div>
              <h2>已有标题 · 直接写作</h2>
              <p className="v3-muted">
                跳过标题生成步骤，直接按选定标题与目标约 1600 字正文方法成稿；可按需附加参考素材或留空直接写。
              </p>
            </div>
          </header>

          <label className="v3-field">
            <span>文章标题（必填）</span>
            <input
              type="text"
              maxLength={300}
              disabled={busy}
              data-testid="v3-direct-title-input"
              value={directTitle}
              onChange={(e) => setDirectTitle(e.target.value)}
              placeholder="输入已经确定的文章标题"
            />
          </label>

          <label className="v3-field">
            <span>核心承诺 / 正文必答要点（可选）</span>
            <textarea
              rows={3}
              maxLength={3000}
              disabled={busy}
              data-testid="v3-direct-promise-input"
              value={directPromise}
              onChange={(e) => setDirectPromise(e.target.value)}
              placeholder="例如：用三张纸做一次试印，讲清页序、折线和装订边距"
            />
          </label>

          <details
            className="v3-fold"
            open={directMaterialsOpen}
            onToggle={(e) => setDirectMaterialsOpen(e.currentTarget.open)}
          >
            <summary>
              附加参考素材（可选 · 当前已选 {materials.length} 份）
            </summary>
            <div style={{ marginTop: 10 }}>{materialBuilderBlock}</div>
          </details>

          <V3PersonaStrip
            choice={personaChoice}
            onChange={setPersonaChoice}
            accountDefault={accountDefaultPersona}
            savingDefault={savingPersona}
            onSaveDefault={(voice) => void handleSaveDefaultPersona(voice)}
            disabled={busy}
          />

          <div className="v3-write-bar__actions">
            <button
              type="button"
              className="cs-button cs-primary v3-cta-lg"
              ref={writeButton}
              data-testid="v3-direct-write-btn"
              disabled={busy || !directTitle.trim()}
              onClick={() => {
                const cleanTitle = directTitle.trim();
                const cleanPromise = directPromise.trim();
                if (!cleanTitle) return;
                void executeWrite(
                  {
                    kind: 'custom',
                    title: cleanTitle,
                    ...(cleanPromise ? { promise: cleanPromise } : {}),
                  },
                  topic.trim() || cleanTitle,
                  materials,
                );
              }}
            >
              <Icon
                name={busyStage === 'write' ? 'loader-circle' : 'pen-line'}
                size={16}
                className={busyStage === 'write' ? 'ww-spin' : undefined}
              />
              <span>{busyStage === 'write' ? '正在直接成稿…' : '直接开始写作'}</span>
            </button>
          </div>
        </section>
      )}

      {entry === 'manuscript' && (
        <section className="v3-card" aria-label="已有母稿直接排版" data-testid="v3-manuscript-entry-panel">
          <header className="v3-card__head">
            <div>
              <h2>已有母稿 · 直接精修或待审稿排版</h2>
              <p className="v3-muted">
                无需重新生成或走旧版人工审核表单，选择当前账号下的已有文章或新导入一份母稿，直接进入排版与待外审导出。
              </p>
            </div>
            <div className="v3-toolbar">
              <ImportManuscript primary label="导入本地 Markdown / 粘贴母稿" />
              <StudioButton onClick={() => navigate({ kind: 'library' })}>资料库带图导入</StudioButton>
            </div>
          </header>

          <label className="v3-field">
            <span>筛选当前账号稿件</span>
            <input
              type="text"
              data-testid="v3-manuscript-filter"
              value={manuscriptQuery}
              onChange={(e) => setManuscriptQuery(e.target.value)}
              placeholder="按标题关键字搜索…"
            />
          </label>

          {manuscripts === null ? (
            <p className="v3-muted">正在读取当前账号稿件…</p>
          ) : filteredManuscripts.length === 0 ? (
            <Empty icon="file-pen">
              当前账号暂无匹配稿件。点击上方「导入本地 Markdown / 粘贴母稿」即可离线创建并直接排版。
            </Empty>
          ) : (
            <div className="v3-manuscript-list" data-testid="v3-manuscript-list">
              {filteredManuscripts.map((row) => (
                <div key={row.id} className="v3-manuscript-row" data-testid={`v3-manuscript-row-${row.id}`}>
                  <div className="v3-manuscript-row__info">
                    <strong>{row.title}</strong>
                    <div className="v3-toolbar">
                      <span className="v3-pill">母稿 v{row.versionNumber ?? 1}</span>
                      <span className="v3-pill">排版 r{row.layoutRevision ?? 0}</span>
                      {row.reviewState === 'blocked' && (
                        <span className="v3-pill v3-pill--err">来源权限受限</span>
                      )}
                    </div>
                  </div>
                  <div className="v3-manuscript-row__actions">
                    <StudioButton
                      onClick={() => navigate({ kind: 'article', id: row.id })}
                    >
                      打开编辑精修
                    </StudioButton>
                    <button
                      type="button"
                      className="cs-button cs-primary"
                      data-testid={`v3-manuscript-layout-${row.id}`}
                      onClick={() => navigate({ kind: 'layout', articleId: row.id })}
                    >
                      直接待审稿排版
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
