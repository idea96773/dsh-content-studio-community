#!/usr/bin/env node
/**
 * 构建脚本（ADR-0008：npm 预构建 lib/，no-build 安装路径）。
 * 产物：
 *   lib/index.js  —— 宿主插件入口（bundle src/host/index.ts；依赖 external，安装侧解析）
 *   lib/shared.js —— 双端契约入口（bundle src/shared/index.ts）
 *   lib/client.js —— Web client 真身：CJS bundle 包 window.__ModuleLoader__.load 外壳
 *                    （dsh-automation/官方 dsh-client-locale 同款加载契约，2026-08-18 实证）；
 *                    react/react-dom/@deepseek-ai/* external（宿主 ModuleLoader 提供，单实例）
 * 类型：tsc -p tsconfig.build.json 产 lib/types/*.d.ts（build script 的另一半）
 */

import { build } from 'esbuild';
import { isBuiltin } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const productDir = process.env.CONTENT_STUDIO_PACK_DIR;
const manifest = JSON.parse(readFileSync(join(root, productDir ? 'release/package.json' : 'package.json'), 'utf8'));
const lib = productDir ? join(productDir, 'lib') : join(root, 'lib');
const bundledInputs = new Set();
function track(inputs) {
  for (const name of Object.keys(inputs)) {
    const match = name.replaceAll('\\', '/').match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/);
    if (match) bundledInputs.add(match[1]);
  }
}
mkdirSync(lib, { recursive: true });

const lockedZod = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages['node_modules/zod'].version;
const installedZod = JSON.parse(readFileSync(new URL(import.meta.resolve('zod/package.json')), 'utf8')).version;
if (installedZod !== lockedZod) throw new Error('Zod 与锁文件不一致，请先安装锁定依赖再构建。');

const common = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: productDir ? 'bundle' : 'external',
  // The desktop updater copies bundles into the existing Harness profile. Embed
  // the plugin's locked validator so that update also installs its security fixes.
  plugins: [{
    name: 'plugin-owned-zod',
    setup(builder) {
      builder.onResolve({ filter: /^zod(?:\/|$)/ }, ({path}) => ({
        path: fileURLToPath(import.meta.resolve(path)),
      }));
    },
  }],
  sourcemap: !productDir,
  logLevel: 'info',
};

for (const [entry, output] of [['src/host/index.ts', 'index.js'], ['src/shared/index.ts', 'shared.js']]) {
  const { metafile } = await build({ ...common, metafile: true, entryPoints: [join(root, entry)], outfile: join(lib, output) });
  if (productDir) {
    const unexpected = Object.values(metafile.outputs).flatMap(file => file.imports)
      .filter(item => item.external && !isBuiltin(item.path));
    if (unexpected.length) throw Error('解压目录安装缺少独立运行依赖：' + unexpected.map(i => i.path).join(', '));
  }
  track(metafile.inputs);
  const bundled = Object.keys(metafile.inputs).some(key => key.includes('node_modules/zod/'));
  const external = Object.values(metafile.outputs).some(file => file.imports.some(item => item.external && /^zod(?:\/|$)/.test(item.path)));
  if (!bundled || external) throw new Error(output + ' 缺少插件锁定的 Zod，无法交付。');
}

// CSS 运行时注入：DSH 插件 client 不带独立 css 文件加载通道（dsh-automation 实证为
// createElement("style") 注入），.css import 编译成自注入模块。
const cssInjectPlugin = {
  name: 'dsh-wewrite-css-inject',
  setup(builder) {
    builder.onLoad({ filter: /\.css$/ }, async (args) => {
      const css = JSON.stringify(readFileSync(args.path, 'utf8'));
      const contents = [
        `const css = ${css};`,
        '(typeof document !== "undefined") && (() => {',
        '  const el = document.createElement("style");',
        '  el.setAttribute("data-dsh-wewrite", "");',
        '  el.appendChild(document.createTextNode(css));',
        '  document.head.appendChild(el);',
        '})();',
        'module.exports = css;',
      ].join('\n');
      return { contents, loader: 'js' };
    });
  },
};

const clientResult = await build({
  metafile: true,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2020',
  entryPoints: [join(root, 'src/client/index.tsx')],
  jsx: 'automatic',
  alias: { '@': join(root, 'src') },
  // 宿主 ModuleLoader 注册表提供（dsh-automation/官方 dsh-client-* 实证）：
  // react、react/jsx-runtime、react-dom、@deepseek-ai/dsh-client-ui-primitives。
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/dsh-client-ui-primitives',
  ],
  plugins: [cssInjectPlugin],
  // write:false 下 esbuild 会把 sourcemap 以 data-URI 内联进 js（体积膨胀 6 倍）；
  // 源码随 repo 开源，map 不随产物分发。
  minify: true,
  logLevel: 'info',
  write: false,
});

for (const out of clientResult.outputFiles) {
  // write:false 无 outfile 时 esbuild 输出名是字面量 '<stdout>'（.map 为 '<stdout>.map'）。
  if (out.path === '<stdout>' || out.path.endsWith('.js')) {
    // 包 __ModuleLoader__.load 外壳：factory(require) 提供 CJS 依赖环境（宿主页面契约）。
    // module/exports 必须在 factory 内声明（dsh-automation 真身同款）——esbuild CJS 产物
    // 引用裸 module.exports，缺声明即浏览器端 "module is not defined"（2026-08-19 实拍踩中）。
    const body = out.text;
    const wrapped = `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;\n${body}\nreturn module.exports; } });\n`;
    writeFileSync(join(lib, 'client.js'), wrapped, 'utf8');
  }
}

track(clientResult.metafile.inputs);
if (productDir) writeFileSync(join(productDir, 'bundled-inputs.json'), JSON.stringify([...bundledInputs].sort()));
console.log('lib/index.js、lib/shared.js、lib/client.js 已生成');
