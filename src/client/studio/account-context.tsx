import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { isAvailableLayoutTheme } from '@/shared/layout-theme';
import { AccountDirectory, type AccountCommand } from '@/shared/accounts';
import type { Route } from '../lib/router';
import type { WewriteRpc } from '../lib/rpc';
import { saveBeforeAccountSwitch } from '../components/editor/useArticleDoc';

export function accountRpc(base: WewriteRpc, id: string | null): WewriteRpc {
  const tickets = new Map<string, string>();
  return {
    async call<T>(method: string, payload: unknown = {}, signal?: AbortSignal) {
      const articleId = (payload as { id?: string } | null)?.id;
      const ticket = method === 'article/save' && articleId ? tickets.get(articleId) : undefined;
      const result = await base.call<{ data: T; editTicket?: string }>(
        'accounts/call',
        {
          account_id: id,
          method,
          payload,
          ...(ticket ? { editTicket: ticket } : {}),
        },
        signal,
      );
      if (result.editTicket && articleId) tickets.set(articleId, result.editTicket);
      return result.data;
    },
  };
}
type BriefDraft = {
  topic: string;
  briefTitle: string;
  approach: string;
  outlineText: string;
  sourcesText: string;
  moreOpen: boolean;
};
interface AccountContext {
  strategyRpc: WewriteRpc;
  briefs: Map<string, BriefDraft>;
  directory: AccountDirectory;
  busy: boolean;
  mutate(method: Exclude<AccountCommand, 'accounts/list'>, input: unknown): Promise<AccountDirectory>;
  remember(route: Route): void;
}
const Context = createContext<AccountContext | null>(null);
export const useAccountContext = () => useContext(Context);
async function migrateLayoutDefault(rpc: WewriteRpc, directory: AccountDirectory) {
  const account = directory.accounts.find(row => row.account_id === directory.current);
  if (!account || account.layoutTheme) return directory;
  let previous: string | null;
  try { previous = localStorage.getItem('studio:visual:default:' + account.account_id); }
  catch { return directory; }
  if (!isAvailableLayoutTheme(previous)) return directory;
  return AccountDirectory.parse(await rpc.call('accounts/layoutTheme', {
    id: account.account_id, theme: previous, expected:null, migrate:true,
  }));
}

/** All Harness slots for one plugin connection observe the same selected account and editor RPC. */
class AccountSelection {
  private state = {directory: null as AccountDirectory | null, busy: false, error: ''};
  private listeners = new Set<() => void>();
  private sequence = 0;
  private timer?: number;
  readonly briefs = new Map<string, BriefDraft>();
  client: WewriteRpc;
  constructor(private readonly rpc: WewriteRpc) { this.client = accountRpc(rpc, null); }
  snapshot = () => this.state;
  private publish(update: Partial<typeof this.state>) {
    this.state = {...this.state, ...update};
    this.listeners.forEach(listener => listener());
  }
  private accept(directory: AccountDirectory) {
    if (this.state.directory?.current !== directory.current)
      this.client = accountRpc(this.rpc, directory.current);
    if (JSON.stringify(this.state.directory) !== JSON.stringify(directory) || this.state.error)
      this.publish({directory, error: ''});
  }
  refresh = async () => {
    if (this.state.busy) return;
    const seq = ++this.sequence;
    try {
      const next = await migrateLayoutDefault(this.rpc, AccountDirectory.parse(await this.rpc.call('accounts/list', {})));
      if (seq !== this.sequence) return;
      if (next.current !== this.state.directory?.current) await saveBeforeAccountSwitch(this.client);
      if (seq === this.sequence) this.accept(next);
    } catch (error) {
      if (seq === this.sequence) this.publish({error: error instanceof Error ? error.message : String(error)});
    }
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      void this.refresh();
      this.timer = window.setInterval(this.refresh, 5000);
      window.addEventListener('focus', this.refresh);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.sequence++;
        window.clearInterval(this.timer);
        window.removeEventListener('focus', this.refresh);
      }
    };
  };
  mutate: AccountContext['mutate'] = async (method, input) => {
    if (this.state.busy) throw new Error('正在保存，请稍候');
    this.sequence++;
    this.publish({busy: true});
    try {
      if (method === 'accounts/select' || method === 'accounts/archive') await saveBeforeAccountSwitch(this.client);
      const next = await migrateLayoutDefault(this.rpc, AccountDirectory.parse(await this.rpc.call(method, input)));
      this.accept(next);
      return next;
    } finally {
      this.publish({busy: false});
    }
  };
}
const selections = new WeakMap<WewriteRpc, AccountSelection>();

const PLANNING_ROUTES = new Set(['strategy', 'launch', 'schedule']);

function readPersistedPlanningRoute(accountId: string | null): Route | null {
  if (!accountId) return null;
  try {
    const raw = localStorage.getItem('studio:last-planning-route:' + accountId);
    if (raw && PLANNING_ROUTES.has(raw)) {
      return { kind: raw } as Route;
    }
  } catch {
    /* ignore storage errors */
  }
  return null;
}

function writePersistedPlanningRoute(accountId: string | null, route: Route) {
  if (!accountId) return;
  try {
    if (PLANNING_ROUTES.has(route.kind)) {
      localStorage.setItem('studio:last-planning-route:' + accountId, route.kind);
    } else if (route.kind !== 'dashboard') {
      localStorage.removeItem('studio:last-planning-route:' + accountId);
    }
  } catch {
    /* ignore storage errors */
  }
}

export function AccountBoundary({
  rpc,
  children,
}: {
  rpc: WewriteRpc;
  children: (client: WewriteRpc, id: string | null, route: Route) => ReactNode;
}) {
  let selection = selections.get(rpc);
  if (!selection) {
    selection = new AccountSelection(rpc);
    selections.set(rpc, selection);
  }
  const {directory, busy, error} = useSyncExternalStore(selection.subscribe, selection.snapshot, selection.snapshot);
  const {client, refresh, mutate, briefs} = selection;
  const id = directory?.current ?? null;
  const lastRoute = useRef<Route | null>(null);
  const remember = useCallback((r: Route) => {
    const normalized: Route = r.kind === 'article' ? { kind: 'home' }
      : r.kind === 'compose' ? { kind: 'compose', ...(r.entry ? { entry: r.entry } : {}) }
      : r.kind === 'strategy' || r.kind === 'writing-brief' || 'articleId' in r ? {kind:r.kind} as Route : r;
    lastRoute.current = normalized;
    writePersistedPlanningRoute(id, normalized);
  }, [id]);
  if (!directory)
    return (
      <div className="cs-account-message" role="status">
        {error || '正在读取账号档案…'} {error && <button onClick={() => void refresh()}>重试</button>}
      </div>
    );
  const initialRoute = lastRoute.current ?? readPersistedPlanningRoute(id) ?? { kind: 'dashboard' };
  return (
    <Context.Provider value={{ strategyRpc: rpc, directory, busy, mutate, remember, briefs }}>
      {error && (
        <div className="cs-account-warning" role="alert">
          {error} <button onClick={() => void refresh()}>重试</button>
        </div>
      )}
      {children(client, id, initialRoute)}
    </Context.Provider>
  );
}
