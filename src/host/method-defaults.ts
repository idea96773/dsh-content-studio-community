import {createHash} from 'node:crypto';
import {generalMethods} from '../shared/general-methods';
import {methodPack, packKey} from '../shared/method-pack';

export const builtinPack = methodPack.parse(generalMethods);
function asset(task:string, text:string) {
  return {promptVersion:packKey(builtinPack)+'/'+task, promptSha256:createHash('sha256').update(text).digest('hex')};
}
export const builtinAssets = {
  title:asset('title',builtinPack.title),body:asset('body',builtinPack.body),
  images:asset('images',builtinPack.images),voice:asset('voice',''),
  coverPlannerWide:asset('planner-wide',builtinPack.coverPlannerWide),
  coverPlannerCompat:asset('planner-compat',builtinPack.coverPlannerCompat),
  coverRenderWide:asset('render-wide',builtinPack.coverRenderWide),
  coverRenderCompat:asset('render-compat',builtinPack.coverRenderCompat),
};
