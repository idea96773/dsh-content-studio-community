import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { generalMethods } from '../shared/general-methods';
import { packKey, type MethodPack, type StoredMethods } from '../shared/method-pack';
import { builtinAssets, builtinPack } from './method-defaults';

const context = new AsyncLocalStorage<MethodPack>();
export const activeMethods = () => context.getStore() ?? builtinPack;
export const withPreferences = (text: string) => {
  const preference = activeMethods().preferences;
  return preference ? text + '\n账号写作偏好（遵守原有事实及来源约束）：' + preference : text;
};

export function choices(state?: StoredMethods) {
  const packs = builtinPack.id === generalMethods.id ? [builtinPack] : [builtinPack, generalMethods];
  const stored = state?.history ?? [];
  return [...packs.filter(p=>!stored.some(item=>packKey(item)===packKey(p))), ...stored];
}
export function selectedPack(state?: StoredMethods) {
  if (!state) return builtinPack;
  const selected = choices(state).find(pack => packKey(pack) === state.active);
  if (!selected) throw Error('上次使用的方法包暂不可用，请导入原版本或切换写作方法');
  return selected;
}
export function usingPack<T>(pack: MethodPack, work: () => T) {
  return context.run(pack, work);
}
export function methodAssets() {
  const pack = activeMethods();
  if (pack === builtinPack) return builtinAssets;
  const digest = createHash('sha256').update(JSON.stringify(pack)).digest('hex');
  const mark = (task:string) => ({promptVersion:packKey(pack) + '/' + task, promptSha256:digest});
  return {
    title:mark('title'), body:mark('body'), images:mark('images'), voice:mark('voice'),
    coverPlannerWide:mark('planner-wide'), coverPlannerCompat:mark('planner-compat'),
    coverRenderWide:mark('render-wide'), coverRenderCompat:mark('render-compat'),
  };
}
