import {expect,it} from 'vitest';
import {convertArticle} from '@/render/convert';
import {articleMarkup} from '@/render/visual-article';

it('does not export legacy themes as another design',()=>{
  const article={title:'试印',markdown:'## 页序\n\n核对页码。',theme:'legacy-unavailable'};
  expect(()=>convertArticle(article)).toThrow('原排版主题不可用');
  expect(articleMarkup(article,{theme:article.theme,fontSize:16,lineHeight:1.85},'')).toContain('不含原排版主题');
  const essays=['studio-essay','studio-manual'].map(theme=>convertArticle({...article,theme}));
  expect(essays[0]).not.toBe(essays[1]);
  for(const html of essays)expect(html).toContain('核对页码');
});
