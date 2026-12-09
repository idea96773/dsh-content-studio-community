// Build a private, installable product from a clean staging directory. The legacy trial keeps its loader ID.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const dirty = execFileSync('git',['status','--porcelain','--untracked-files=normal'],{cwd:root,encoding:'utf8'}).trim().length > 0;
const output = path.resolve(process.argv[2] || path.join(root,'dist-release'));
const stage = fs.mkdtempSync(path.join(os.tmpdir(),'content-studio-pack-'));
const manifest = read(path.join(root,'release/package.json'));
const community = manifest.studioEdition === 'general';
const lock = read(path.join(root,'package-lock.json')).packages;
const source = execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const write = (file,data) => fs.writeFileSync(path.join(stage,file), JSON.stringify(data,null,2)+'\n');
try {
  fs.cpSync(path.join(root,'release'),stage,{recursive:true});
  fs.copyFileSync(path.join(root,'LICENSE'),path.join(stage,'LICENSE'));
  execFileSync(process.execPath,[path.join(root,'scripts/build.mjs')],{env:{...process.env,CONTENT_STUDIO_PACK_DIR:stage},stdio:'inherit'});
  fs.cpSync(path.join(root,'lib/types'),path.join(stage,'lib/types'),{recursive:true});
  const themeDir=path.join(stage,'lib/types/client/studio');
  fs.mkdirSync(themeDir,{recursive:true});
  if (!community) fs.copyFileSync(path.join(root,'src/client/studio/VisualThemeTemplates.json'),path.join(themeDir,'VisualThemeTemplates.json'));
  // A local directory install is a link; there may be no node_modules next to this package.
  execFileSync(process.execPath,['--input-type=module','-e',
    "const host=await import('./lib/index.js'); if(typeof host.apply!=='function') throw Error('Invalid plugin entry'); await import('./lib/shared.js');"
  ],{cwd:stage});
  const bundled = new Set(read(path.join(stage,'bundled-inputs.json')));
  const runtime = ['@lezer/markdown','marked','rrule','zod'];
  manifest.dependencies = Object.fromEntries(runtime.map(name=>[name,lock['node_modules/'+name].version]));
  write('package.json',manifest);
  const names = new Set([...bundled,...runtime]);
  // Include the locked transitive dependencies of host externals and the license texts of browser-bundled code.
  const visit = name => {
    for (const dep of Object.keys(lock['node_modules/'+name].dependencies ?? {})) {
      if (!names.has(dep)) { names.add(dep); visit(dep); }
    }
  };
  runtime.forEach(visit);
  const components = [];
  for (const name of [...names].sort()) {
    const dir = path.join(root,'node_modules',name);
    const info = read(path.join(dir,'package.json'));
    const files = fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile() && /^(licen[cs]e|copying|notice)([.-]|$)/i.test(x.name));
    const dst = path.join(stage,'licenses',name);
    fs.mkdirSync(dst,{recursive:true});
    if (!files.length && name.startsWith('@uiw/')) {
      fs.copyFileSync(path.join(stage,'licenses/uiw-MIT.txt'),path.join(dst,'LICENSE'));
      files.push({name:'LICENSE',copied:true});
    }
    if (!files.length) throw Error('缺少依赖许可文本 '+name);
    for (const file of files.filter(file=>!file.copied)) fs.copyFileSync(path.join(dir,file.name),path.join(dst,file.name));
    components.push({name,version:info.version,license:info.license ?? null,bundled:bundled.has(name),notices:files.map(f=>f.name)});
  }
  if (!community) fs.copyFileSync(path.join(root,'src/client/studio/VisualThemeTemplates.LICENSE'),path.join(stage,'licenses/themes-AGPL.txt'));
  const skill = read(path.join(root,'src/host/skill-assets/last30days-cn.json'));
  fs.mkdirSync(path.join(stage,'licenses/last30days-cn'),{recursive:true});
  fs.writeFileSync(path.join(stage,'licenses/last30days-cn/LICENSE'),skill.license);
  components.push({name:'last30days-cn',version:skill.revision,license:'MIT',bundled:true,notices:['LICENSE']});
  write('COMPONENTS.json',components);
  write('SOURCE.json',{repository:manifest.repository.url,commit:source,dirty,name:manifest.name,version:manifest.version});
  fs.mkdirSync(output,{recursive:true});
  const npm = process.env.npm_execpath;
  if (!npm) throw Error('请通过 npm run release:candidate 运行。');
  const [pack] = JSON.parse(execFileSync(process.execPath,[npm,'pack','--ignore-scripts','--json','--pack-destination',output],{cwd:stage,encoding:'utf8'}));
  const files = new Set(pack.files.map(f=>f.path));
  for (const name of ['package.json','README.md','LICENSE','NOTICES.md','SOURCE.json','COMPONENTS.json',...(community ? [] : ['licenses/themes-AGPL.txt']),'cordis.patch.yml','icon.svg','locale/zh.json','lib/index.js','lib/client.js','lib/shared.js','lib/types/host/index.d.ts'])
    if (!files.has(name)) throw Error('候选包缺少 '+name);
  for (const file of files) if (!/^(?:lib\/(?:index\.js|shared\.js|client\.js|types\/(?:.+\.d\.ts|client\/studio\/VisualThemeTemplates\.json))|licenses\/.+|locale\/(?:zh|en)\.json|(?:package|SOURCE|COMPONENTS)\.json|icon\.svg|cordis\.patch\.yml|README\.md|NOTICES\.md|LICENSE)$/.test(file)) throw Error('未列入发行清单的文件 '+file);
  const sha256=createHash('sha256').update(fs.readFileSync(path.join(output,pack.filename))).digest('hex');
  fs.writeFileSync(path.join(output,pack.filename+'.sha256'),sha256+'  '+pack.filename+'\n');
  const inventory = {};
  for (const [scope, filename] of [['plugin','package-lock.json'],['website','website/package-lock.json']]) {
    if (community && scope === 'website') continue;
    const packages=read(path.join(root,filename)).packages;
    inventory[scope]=Object.entries(packages).filter(([location])=>location).map(([location,p])=>({
      location,version:p.version,license:p.license ?? null,dev:!!p.dev,optional:!!p.optional,
    }));
  }
  fs.writeFileSync(path.join(output,'dependency-licenses.json'),JSON.stringify(inventory,null,2)+'\n');
  fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify({name:pack.name,version:pack.version,source,dirty,filename:pack.filename,sha256,files:[...files].sort(),components},null,2)+'\n');
  fs.copyFileSync(path.join(root,'release/README.md'),path.join(output,'recovery.md'));
  fs.copyFileSync(path.join(root,'CHANGELOG.md'),path.join(output,'release-notes.md'));
  console.log(pack.filename,sha256,files.size+' files');
} finally { fs.rmSync(stage,{recursive:true,force:true}); }
