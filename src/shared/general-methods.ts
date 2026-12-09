import type { MethodPack } from './method-pack';

const planner = '阅读完整文章，选一个能代表核心信息的具体物件、场景或对比关系。提炼一行可独立理解的短标题，提出一套构图。描述主体、视线、字重、留白及缩略图裁切重点。只使用原文支持的事实，避免伪造新闻现场和商标。';
const cover = '为《【article_title】》绘制编辑封面。使用【wide_layout_pattern】，主题为【visual_concept】，主体为【visual_subject】。构图【composition】，视觉语言【art_direction】，色彩与材质【color_and_material】。仅按原字绘制标题「【cover_headline】」、可选副题「【cover_subline】」和栏目「【cover_label】」，空项省去。检查文字边界、对比度和小尺寸可读性。【factual_and_visual_constraints】';
export const generalMethods: MethodPack = {
  format: 1, id: 'general', name: '通用写作', version: '1.0.0', preferences: '',
  title: '从读者要解决的问题出发，先列出材料可以回答的问题、可靠证据与未知之处。围绕不同角度生成 15 个各自成立的中文标题。用具体对象和动作替代空泛形容，保留重要限定。根据请求提供的评分维度逐项评估，指出兑现标题承诺的正文位置。按指定 JSON 交付候选、推荐和对照方案。',
  body: '围绕《这里粘贴标题》兑现标题承诺。先给读者一个具体情境或关键结论，再用材料中的事实、例子或操作步骤逐层解释。用小标题组织段落，保留来源、日期、单位和限制，明确区分事实和观点。结尾给出可执行的下一步。篇幅依信息量安排，通常约 1600 字。只写可直接编辑的 Markdown 正文。',
  images: '通读全文，找出最需要图示的三个不同位置。分别设计场景、过程或对照，指明应插入的原文句子、该图解决的问题、画面元素和图注。需要实证的内容给出作者可核实的原始来源线索，解释性插图提供可独立使用的中文绘图指令。不要虚构链接或数据。',
  coverPlannerWide: planner + '为横向长画幅规划视觉重心。',
  coverPlannerCompat: planner + '正中保留能独立裁切为方形的主体和文字。',
  coverRenderWide: cover + '采用横向宽幅构图。',
  coverRenderCompat: cover + '关键内容留在中央方形安全区。',
  voices: [],
  rules: {
    methods: ['读者提问','现场观察','方法拆解','变化前后','选择比较','案例复盘','概念辨析','关键数据','经验总结','适用边界','行动清单','常见误区'],
    dimensions: {事实准确:25,读者价值:20,具体程度:15,表达清晰:15,角度新意:10,内容兑现:15},
    roles: ['首选','实用指南','阅读兴趣','检索友好','角度实验'],
    rewriteGroups: ['精简','解释','不同视角'],
    formulaCards: ['问题','场景','比较','步骤','结果','限制','例子'],
  },
};
