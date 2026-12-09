import { nativeSessionId } from '../shared/strategy-assistant';
import type { AgentScope, HostContext, NativeSessionHeader, ToolRunContext } from './platform';
import { WewriteServiceError } from './service-errors';

function archived(ctx: HostContext, id: string) {
  const registry = ctx.get?.('workspaceRegistry') as { archivedSessionIds?: readonly string[] } | undefined;
  return registry?.archivedSessionIds?.includes(id) === true;
}

/** Match the native session controller's live identity check, without reading messages or projections. */
function eligibleHeader(header: NativeSessionHeader | undefined, id: string) {
  return header?.id === id && header.origin !== 'subagent';
}

export async function nativeSessionAvailable(ctx: HostContext, id: string) {
  if (!nativeSessionId.safeParse(id).success || archived(ctx, id)) return false;
  const session = ctx.sessions?.get(id);
  if (session) return session.id === id && eligibleHeader(session.header, id);
  const persistence = ctx.get?.('sessionPersistence') as {
    stat?(id: string): Promise<{ header: NativeSessionHeader; formatStatus: string } | undefined>;
  } | undefined;
  const stored = await persistence?.stat?.(id);
  return stored?.formatStatus === 'current' && eligibleHeader(stored.header, id);
}

/** ToolRuntime supplies the executing Agent. An agent-less, stale or inherited call cannot borrow the mount. */
export function toolSessionId(ctx: HostContext, mounted: AgentScope, exec: ToolRunContext): string {
  const id = mounted.id;
  if (typeof id === 'string' && nativeSessionId.safeParse(id).success && !archived(ctx, id)) {
    const live = ctx.agents?.get?.(id);
    const session = ctx.sessions?.get(id);
    if (session?.id === id && eligibleHeader(session.header, id) &&
        live === mounted && live.session === session && exec.agent === live) return id;
  }
  throw new WewriteServiceError('strategy-session-unavailable', '无法核验执行工具的原生会话，请从账号策划重新打开绑定的对话。');
}
