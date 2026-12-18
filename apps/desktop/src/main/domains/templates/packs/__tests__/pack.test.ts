import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fixtureLink } from '../../../__tests__/fixture-link.js';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BUILTIN_STYLE_KITS } from '@linetest/contracts';
import {
  BUILTIN_DIRECTOR_BLUEPRINTS,
  BUILTIN_HTML_COMPONENTS,
  exportTemplatePack,
  importTemplatePack,
  saveClipAsComponentTemplate,
  saveWorkAsBlueprint,
} from '../../index.js';
import { fixture, html, library, svg } from '../../capture/__tests__/fixture.js';
import { readLtpackZip, writeLtpackZip } from '../ltpack-zip.js';

const fault = vi.hoisted(() => ({ path: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (to === fault.path && from.includes('.stage-') && !from.includes('.previous-')) {
        fault.path = '';
        throw new Error('模拟发布失败');
      }
      return fs.renameSync(from, to);
    },
  };
});

let test: ReturnType<typeof fixture>;
let packFilePath: string;
let configDir: string;
beforeEach(() => {
  test = fixture();
  packFilePath = join(test.root, 'demo.ltpack');
  configDir = join(test.root, 'other');
});
afterEach(() => {
  fault.path = '';
  rmSync(test.root, { recursive: true, force: true });
});

function json(value: unknown) {
  return Buffer.from(JSON.stringify(value));
}
function example(id = 'my_card', extra: object = {}, code = html) {
  const path = 'components/' + id + '/manifest.json';
  const pack = {
    id: 'pack_demo',
    license: 'MIT',
    name: '示例',
    version: '1.0.0',
    schemaVersion: 1,
    components: [path],
    styleKits: [] as string[],
    blueprints: [] as string[],
  };
  const meta = {
    ...BUILTIN_HTML_COMPONENTS[0],
    id,
    source: 'user',
    opaqueBackdrop: false,
    trackPreference: 'overlay',
    defaultProps: { title: '模板' },
    propsFields: [],
    sourceFile: 'scene.ts',
    ...extra,
  };
  const files = new Map([
    ['pack.json', json(pack)],
    [path, json(meta)],
    ['components/' + id + '/scene.ts', Buffer.from(code)],
  ]);
  return { files, pack, path, meta };
}
function load(data: Buffer, replace?: boolean) {
  writeFileSync(packFilePath, data);
  return importTemplatePack({ configDir, packFilePath, ...(replace ? { replace } : {}) });
}
async function refuse(data: Buffer) {
  await expect(load(data)).rejects.toThrow();
  expect(existsSync(join(configDir, 'templates'))).toBe(false);
}
function exportInput() {
  return {
    configDir: test.configDir,
    registry: test.registry,
    userProvider: test.userProvider,
    outputPath: packFilePath,
    name: '个人画件合集',
    version: '1.2.3',
    author: '作者',
    componentIds: ['title_card', 'end_card'],
    styleKitIds: ['recipe_style'],
    blueprintIds: ['recipe'],
  };
}

it('从正常入口导出两种画件、风格和配方，再导入全新目录立即检索及物化', async () => {
  const { input, registry } = test;
  await saveClipAsComponentTemplate({ ...input, id: 'title_card' });
  await saveClipAsComponentTemplate({ ...input, id: 'end_card', clipId: 'end' });
  saveWorkAsBlueprint({ ...input, id: 'recipe', registry });
  await registry.refresh();
  const saved = await exportTemplatePack(exportInput());
  const files = readLtpackZip(readFileSync(packFilePath));
  expect([...files.keys()]).toEqual([
    'pack.json',
    'components/title_card/manifest.json',
    'components/title_card/scene.ts',
    'components/end_card/manifest.json',
    'components/end_card/scene.ts',
    'styles/recipe_style.json',
    'blueprints/recipe.json',
  ]);
  expect(Buffer.concat([...files.values()]).toString()).not.toMatch(
    /thumbnailDataUrl|legacySceneTemplateId|linetest-capture-/,
  );
  const summary = await importTemplatePack({ configDir, packFilePath });
  expect(summary).toEqual(saved);
  expect(summary).toMatchObject({
    packName: '个人画件合集',
    version: '1.2.3',
    components: ['title_card', 'end_card'],
    styleKits: ['recipe_style'],
    blueprints: ['recipe'],
  });
  const target = library(configDir);
  await target.registry.refresh();
  expect(target.registry.search({ source: 'user' }).total).toBe(4);
  expect(target.registry.resolveStyleKit('recipe_style')).toEqual(
    registry.resolveStyleKit('recipe_style'),
  );
  expect(target.registry.resolveBlueprint('recipe')).toEqual(registry.resolveBlueprint('recipe'));
  expect(target.registry.materializeComponent({ templateId: 'title_card' }).source).toBe(html);
  expect(target.registry.materializeComponent({ templateId: 'end_card' }).source).toBe(svg);
});

it('空选、内置、缺失和扫描后被替换的个人模板不允许导出，原目标保留', async () => {
  const { input, registry } = test;
  await saveClipAsComponentTemplate({ ...input, id: 'original' });
  await registry.refresh();
  writeFileSync(packFilePath, 'old');
  const options = { ...exportInput(), styleKitIds: [], blueprintIds: [] };
  for (const componentIds of [[], ['html_bento_showcase'], ['original', 'missing']]) {
    await expect(exportTemplatePack({ ...options, componentIds })).rejects.toThrow();
  }
  writeFileSync(
    join(input.configDir, 'templates/components/original/scene.ts'),
    'export function renderFrame(){return fetch()}',
  );
  await expect(exportTemplatePack({ ...options, componentIds: ['original'] })).rejects.toThrow();
  expect(readFileSync(packFilePath, 'utf8')).toBe('old');
});

it('文件对话框选中的软链、硬链接和超大文件仍须拒绝', async () => {
  const other = join(test.root, 'other.ltpack');
  writeFileSync(other, writeLtpackZip(example().files));
  fixtureLink(other, packFilePath);
  await expect(importTemplatePack({ configDir, packFilePath })).rejects.toThrow();
  await expect(exportTemplatePack(exportInput())).rejects.toThrow('不安全');
  rmSync(packFilePath);
  linkSync(other, packFilePath);
  await expect(importTemplatePack({ configDir, packFilePath })).rejects.toThrow();
  rmSync(packFilePath);
  await refuse(Buffer.alloc(16 * 1024 * 1024 + 1));
});

it.each([
  'index.js',
  'install.sh',
  'components/my_card/payload.cjs',
  'components/my_card/scene.js',
  'components/ghost/manifest.json',
  'styles/orphan.json',
  'thumbnails/ghost.png',
  'thumbnails/my_card.png',
])('拒绝未声明文件或伪造缩略图 %s', async (name) => {
  const { files } = example();
  files.set(name, Buffer.from('not allowed'));
  await refuse(writeLtpackZip(files));
});

it('引用缺失、目录与 ID 不符、入口非法、标识跨层冲突或清单夹带字段都整包拒绝', async () => {
  const { files, path, pack, meta } = example();
  for (const bad of [
    { id: 'other' },
    { sourceFile: 'payload.cjs' },
    { sourceFile: '../scene.ts' },
    { entry: 'index.js' },
  ]) {
    files.set(path, json({ ...meta, ...bad }));
    await refuse(writeLtpackZip(files));
  }
  files.set(path, json(meta));
  for (const bad of [
    { components: [path, path] },
    { styleKits: ['styles/missing.json'] },
    { entry: 'index.js' },
    { name: '/Users/secret/document' },
  ]) {
    files.set('pack.json', json({ ...pack, ...bad }));
    await refuse(writeLtpackZip(files));
  }
  const style = 'styles/my_card.json';
  files.set(style, json({ ...BUILTIN_STYLE_KITS[0], id: 'my_card' }));
  files.set('pack.json', json({ ...pack, styleKits: [style] }));
  await refuse(writeLtpackZip(files));
});

it('不能借不同的模板类型覆盖内置画件、风格或配方', async () => {
  await refuse(writeLtpackZip(example('html_bento_showcase').files));
  const { files, pack } = example();
  const style = 'styles/style_swiss_minimal.json';
  files.set(style, json({ ...BUILTIN_STYLE_KITS[0], id: 'style_swiss_minimal' }));
  files.set('pack.json', json({ ...pack, styleKits: [style] }));
  await refuse(writeLtpackZip(files));
  files.delete(style);
  const bp = 'blueprints/bp_kinetic_typography.json';
  files.set(bp, json(BUILTIN_DIRECTOR_BLUEPRINTS[0]));
  files.set('pack.json', json({ ...pack, blueprints: [bp] }));
  await refuse(writeLtpackZip(files));
});

it.each([
  'Math.random()',
  'Date.now()',
  'new Date()',
  'performance.now()',
  'crypto.randomUUID()',
  'fetch("https://example.org")',
  'eval("1")',
  'Function("1")',
  'window',
  'document',
  '"<script>alert(1)</script>"',
  '"<img onerror=x>"',
  '"javascript:run()"',
  'unknownCall()',
  '"<di"+"v on"+"click=bad>bad</div>"',
])('一个合法画件和 %s 同包时全部拒绝', async (expr) => {
  const { files, pack } = example();
  const other = example('evil', {}, 'export function renderFrame(){return ' + expr + '}');
  pack.components.push(other.path);
  for (const [name, data] of other.files) if (name !== 'pack.json') files.set(name, data);
  files.set('pack.json', json(pack));
  await refuse(writeLtpackZip(files));
});

it('拒绝不便携的说明和嵌套默认参数', async () => {
  for (const extra of [
    { description: '/Users/private/key' },
    { defaultProps: { key: 'file:///tmp/data' } },
    { defaultProps: { key: { local: 'C:\\Folder\\file' } } },
  ]) {
    await refuse(writeLtpackZip(example('mine', extra).files));
  }
});

it('伪造的内置来源、缩略图、旧模板身份均不落盘，同名个人模板可完整替换', async () => {
  const forged = {
    source: 'builtin',
    legacySceneTemplateId: 'overlay_keyword_pop',
    thumbnailDataUrl: 'data:image/png;base64,AAAA',
  };
  const { files } = example('mine', { ...forged, name: '旧名字' });
  files.set('thumbnails/mine.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await load(writeLtpackZip(files));
  const folder = join(configDir, 'templates/components/mine');
  expect(readdirSync(folder).sort()).toEqual(['manifest.json', 'scene.ts']);
  const stored = readFileSync(join(folder, 'manifest.json'), 'utf8');
  expect(stored).not.toMatch(/legacySceneTemplateId|thumbnailDataUrl|builtin/);
  expect(JSON.parse(stored)).toMatchObject({ source: 'user' });
  const next = example('mine', { name: '新版' });
  // 默认导入严禁静默覆盖同名已有个人模板，防止第三方包劫持既有画件。
  await expect(load(writeLtpackZip(next.files))).rejects.toThrow('个人模板已存在');
  expect(library(configDir).userProvider.resolveUserComponentSource('mine')?.meta.name).toBe(
    '旧名字',
  );
  // 仅显式传入 replace: true 才允许原子替换。
  await load(writeLtpackZip(next.files), true);
  expect(library(configDir).userProvider.resolveUserComponentSource('mine')?.meta.name).toBe(
    '新版',
  );
});

it('第二项发布失败时还原已换入的第一项，不留下暂存目录', async () => {
  const { files, pack } = example('mine', { name: '旧版' });
  await load(writeLtpackZip(files));
  const style = 'styles/other_style.json';
  const next = example('mine', { name: '新版' });
  next.files.set(style, json({ ...BUILTIN_STYLE_KITS[0], id: 'other_style' }));
  next.files.set('pack.json', json({ ...pack, styleKits: [style] }));
  const root = join(configDir, 'templates');
  fault.path = join(root, style);
  await expect(load(writeLtpackZip(next.files), true)).rejects.toThrow('模拟发布失败');
  expect(library(configDir).userProvider.resolveUserComponentSource('mine')?.meta.name).toBe(
    '旧版',
  );
  expect(readdirSync(root).filter((name) => name.startsWith('.'))).toEqual([]);
  expect(existsSync(join(root, style))).toBe(false);
});

it('目标子目录软链不能用作暂存或替换位置', async () => {
  const templates = join(configDir, 'templates');
  mkdirSync(templates, { recursive: true });
  fixtureLink(test.workDirectory, join(templates, 'components'), 'dir');
  await expect(load(writeLtpackZip(example().files))).rejects.toThrow();
  expect(readdirSync(test.workDirectory)).toEqual(['scenes']);
  expect(readdirSync(templates)).toEqual(['components']);
});

it('拒绝伪造非 HTML 画件的透明声明，支持 TypedArray 画件并允许从含父目录软链的路径导入', async () => {
  const badSvg = example(
    'bad_svg',
    { runtime: 'svg', opaqueBackdrop: false },
    'export function renderFrame(){ return "<rect width=\\"10\\" height=\\"10\\" />"; }',
  );
  await refuse(writeLtpackZip(badSvg.files));
  const typedPack = example(
    'typed_card',
    {},
    'export function renderFrame(){ const b = new Uint8Array(64); return { html: String(b.length), css: "", opaqueBackdrop: false }; }',
  );
  // 合法用户从经软链映射的父目录（如云盘）选中非软链 .ltpack 文件应可正常导入。
  const realDir = join(test.root, 'real-packs');
  mkdirSync(realDir, { recursive: true });
  const realPack = join(realDir, 'ok.ltpack');
  writeFileSync(realPack, writeLtpackZip(typedPack.files));
  const linkDir = join(test.root, 'icloud-link');
  fixtureLink(realDir, linkDir, 'dir');
  const summary = await importTemplatePack({
    configDir,
    packFilePath: join(linkDir, 'ok.ltpack'),
  });
  expect(summary.components).toEqual(['typed_card']);
});
