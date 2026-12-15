import {
  existsSync,
  linkSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DesktopRequestSchema } from '@linetest/contracts';
import {
  buildSceneTemplate,
  deleteUserTemplate,
  saveClipAsComponentTemplate,
  saveWorkAsBlueprint,
} from '../../index.js';
import { fixture, html, info } from './fixture.js';

let test: ReturnType<typeof fixture>;
beforeEach(() => {
  test = fixture();
});
afterEach(() => {
  rmSync(test.root, { recursive: true, force: true });
});

it('窄桥只接受声明式输入，导出选择非空且各清单补齐空数组', () => {
  const requests = [
    { type: 'save_clip_as_component_template', clipId: 'one', ...info },
    { type: 'save_work_as_blueprint', ...info },
    { type: 'delete_user_template', kind: 'component', id: 'mine' },
    { type: 'import_template_pack' },
    { type: 'export_template_pack', name: ' 我的模板 ', componentIds: ['mine'] },
  ];
  for (const req of requests) {
    expect(DesktopRequestSchema.safeParse(req).success).toBe(true);
    for (const field of ['filePath', 'outputPath', 'source'])
      expect(DesktopRequestSchema.safeParse({ ...req, [field]: 'test' }).success).toBe(false);
  }
  expect(DesktopRequestSchema.parse(requests[4])).toMatchObject({
    name: '我的模板',
    styleKitIds: [],
    blueprintIds: [],
  });
  expect(
    DesktopRequestSchema.safeParse({ type: 'export_template_pack', name: '空包' }).success,
  ).toBe(false);
  expect(DesktopRequestSchema.safeParse({ ...requests[0], tags: [' '.repeat(12)] }).success).toBe(
    false,
  );
});

it('采用与指定候选均可保存，个人目录能立即读取、搜索并物化', async () => {
  const { input, registry, userProvider, work } = test;
  const { id, meta } = await saveClipAsComponentTemplate(input);
  expect(id).toMatch(/^user_/);
  expect(meta).toMatchObject({
    runtime: 'html',
    source: 'user',
    opaqueBackdrop: false,
    trackPreference: 'overlay',
    defaultDurationTicks: 30000,
  });
  expect(meta.propsFields.map((f) => f.type)).toEqual([
    'string',
    'boolean',
    'number',
    'string_list',
  ]);
  const clip = work.tracks[0]?.clips[1];
  const second = work.tracks[0]?.clips[0]?.takes[0];
  if (!clip || !second) throw new Error('夹具错误');
  clip.takes.push({ ...second, id: 'alternate' });
  const saved = await saveClipAsComponentTemplate({
    ...input,
    id: 'my_svg',
    takeId: 'alternate',
    propsFields: [{ key: 'count', type: 'number', label: '计数', required: true, min: 1 }],
  });
  expect(saved.meta).toMatchObject({
    runtime: 'svg',
    opaqueBackdrop: true,
    propsFields: [{ defaultValue: 2 }],
  });
  expect((await userProvider.listTemplates()).components).toHaveLength(2);
  await registry.refresh();
  expect(registry.search({ source: 'user' }).items).toEqual(
    expect.arrayContaining([expect.objectContaining({ id, source: 'user', userPriority: true })]),
  );
  expect(registry.materializeComponent({ templateId: id })).toMatchObject({
    source: html,
    props: { count: 2 },
  });
  expect(registry.materializeComponent({ templateId: saved.id }).runtime).toBe('svg');
});

it.each([
  'Math.random()',
  'Date.now()',
  '"<script></script>"',
  '"<div onclick=bad>"',
  '"javascript:bad"',
])('拒绝不安全画件 %s', async (expr) => {
  writeFileSync(test.source, 'export function renderFrame(){return ' + expr + '}');
  await expect(saveClipAsComponentTemplate(test.input)).rejects.toThrow();
  expect(existsSync(test.configDir)).toBe(false);
});

it.each([
  'if(width<height) throw Error(); return "<div/>"',
  'return {html:"<div/>",elements:[{id:"x",box:{x:1100,y:0,width:10,height:10}}]}',
  'return "<di"+"v on"+"click=bad>bad</div>"',
  'return {html:"<div/>",css:"div{animation: spin 1s}"}',
])('双画幅运行失败或净化诊断不能静默通过 %s', async (body) => {
  writeFileSync(test.source, 'export function renderFrame({width,height}){' + body + '}');
  await expect(saveClipAsComponentTemplate(test.input)).rejects.toThrow();
  expect(existsSync(test.configDir)).toBe(false);
});

it('连续执行检测依赖前次结果的 SVG，拒绝带外部资源的原始 SVG', async () => {
  for (const code of [
    'let i=0; export function renderFrame(){return "<text>"+i+++"</text>"}',
    'export function renderFrame(){return \x27<image href="https://test.example/i.png"/>\x27}',
  ]) {
    writeFileSync(join(test.workDirectory, 'scenes/end.ts'), code);
    await expect(saveClipAsComponentTemplate({ ...test.input, clipId: 'end' })).rejects.toThrow();
  }
  expect(existsSync(test.configDir)).toBe(false);
});

it('拒绝内置标识、字段不匹配、无效候选与本地路径', async () => {
  const { input, configDir, work } = test;
  for (const id of [
    'html_kinetic_headline',
    'overlay_keyword_pop',
    'bp_kinetic_typography',
    'style_swiss_minimal',
    '../escape',
  ]) {
    await expect(saveClipAsComponentTemplate({ ...input, id })).rejects.toThrow();
    expect(() => deleteUserTemplate({ configDir, kind: 'component', id })).toThrow();
  }
  await expect(saveClipAsComponentTemplate({ ...input, takeId: 'missing' })).rejects.toThrow();
  await expect(
    saveClipAsComponentTemplate({
      ...input,
      propsFields: [{ key: 'count', label: '数量', type: 'number', max: 1, required: true }],
    }),
  ).rejects.toThrow();
  const payload = work.tracks[0]?.clips[1]?.takes[0]?.payload;
  if (payload?.kind !== 'custom_scene') throw new Error('夹具错误');
  for (const path of ['/Users/private/key', 'C:\\private\\key', 'file:///etc/passwd']) {
    await expect(saveClipAsComponentTemplate({ ...input, tagline: path })).rejects.toThrow(
      '本机路径',
    );
    payload.props.nested = { path };
    await expect(saveClipAsComponentTemplate(input)).rejects.toThrow('本机路径');
    delete payload.props.nested;
  }
  expect(existsSync(configDir)).toBe(false);
});

it('拒绝链接、硬链接、非法编码和超限的候选源码', async () => {
  const { source, root, input } = test;
  const other = join(root, 'other');
  renameSync(source, other);
  symlinkSync(other, source);
  await expect(saveClipAsComponentTemplate(input)).rejects.toThrow();
  rmSync(source);
  linkSync(other, source);
  await expect(saveClipAsComponentTemplate(input)).rejects.toThrow();
  rmSync(source);
  for (const invalid of [Buffer.from([0xff]), Buffer.alloc(256 * 1024 + 1)]) {
    writeFileSync(source, invalid);
    await expect(saveClipAsComponentTemplate(input)).rejects.toThrow();
  }
  expect(existsSync(test.configDir)).toBe(false);
});

it('按主轨时间抽取节拍，沿用已知风格并引用未刷新入目录的个人模板', async () => {
  const { input, registry, work } = test;
  await registry.refresh();
  const { id } = await saveClipAsComponentTemplate(input);
  work.templateContext = { styleKitId: 'style_swiss_minimal' };
  const payload = work.tracks[0]?.clips[1]?.takes[0]?.payload;
  if (payload?.kind !== 'custom_scene') throw new Error('夹具错误');
  payload.templateId = id;
  const result = saveWorkAsBlueprint({ ...input, registry });
  expect(result.createdStyleKit).toBeUndefined();
  expect(result.blueprint).toMatchObject({
    defaultStyleKitId: 'style_swiss_minimal',
    supportedAspectRatios: ['9:16', '16:9'],
    beats: [
      { role: 'hook', label: 'start', targetSeconds: 1, componentId: id },
      { role: 'outro', label: 'end', targetSeconds: 2.5 },
    ],
    recommendedComponentIds: [id],
  });
});

it('缺失风格时固化主题和混音，三类个人项均可删除，空主轨不能保存', async () => {
  const { input, work, registry, userProvider, configDir } = test;
  work.templateContext = { styleKitId: 'missing_style' };
  const { createdStyleKit, blueprint } = saveWorkAsBlueprint({
    ...input,
    registry,
    id: 'mine',
    genre: 'kinetic',
  });
  expect(createdStyleKit).toMatchObject({
    id: 'mine_style',
    visualTheme: work.visualTheme,
    audioPackage: work.audioMix,
  });
  expect(blueprint.recommendedComponentIds).toContain('html_kinetic_headline');
  expect(await userProvider.listTemplates()).toMatchObject({
    styleKits: [createdStyleKit],
    blueprints: [blueprint],
  });
  const { id } = await saveClipAsComponentTemplate(input);
  deleteUserTemplate({ configDir, kind: 'component', id });
  deleteUserTemplate({ configDir, kind: 'style_kit', id: 'mine_style' });
  deleteUserTemplate({ configDir, kind: 'blueprint', id: 'mine' });
  expect(await userProvider.listTemplates()).toEqual({
    components: [],
    styleKits: [],
    blueprints: [],
  });
  expect(() => deleteUserTemplate({ configDir, kind: 'component', id })).toThrow('不存在');
  work.tracks = [];
  expect(() => saveWorkAsBlueprint({ ...input, registry })).toThrow(
    '作品至少需要一个画面片段才能存为成片配方',
  );
});

it('保存与删除都拒绝模板根和目录内的软链', async () => {
  const { configDir, root, source, input } = test;
  const base = join(configDir, 'templates');
  mkdirSync(configDir);
  symlinkSync(root, base, 'dir');
  await expect(saveClipAsComponentTemplate(input)).rejects.toThrow();
  rmSync(base);
  const dir = join(base, 'components', 'mine');
  mkdirSync(dir, { recursive: true });
  symlinkSync(source, join(dir, 'scene.ts'));
  expect(() => deleteUserTemplate({ configDir, kind: 'component', id: 'mine' })).toThrow();
  mkdirSync(join(base, 'styles'));
  symlinkSync(source, join(base, 'styles/mine.json'));
  expect(() => deleteUserTemplate({ configDir, kind: 'style_kit', id: 'mine' })).toThrow();
  expect(existsSync(source)).toBe(true);
});

it.each(['canvas_chapter_title', 'three_hero_stage'] as const)(
  '用 %s 的绘图与测量入口进行无界面预审',
  async (templateId) => {
    const { input, source, work } = test;
    const payload = work.tracks[0]?.clips[1]?.takes[0]?.payload;
    if (payload?.kind !== 'custom_scene') throw new Error('夹具错误');
    const scene = buildSceneTemplate(templateId);
    payload.runtime = scene.meta.runtime;
    writeFileSync(source, scene.code);
    const { meta } = await saveClipAsComponentTemplate(input);
    expect(meta.runtime).toBe(scene.meta.runtime);
  },
);

it('非首帧异常和运行时生成的危险 SVG 也不能入库', async () => {
  writeFileSync(
    test.source,
    'export function renderFrame({progress}) { if(progress>0) throw Error(); return "<div/>" }',
  );
  await expect(saveClipAsComponentTemplate(test.input)).rejects.toThrow();
  writeFileSync(
    join(test.workDirectory, 'scenes/end.ts'),
    'export function renderFrame(){return "<image hr"+"ef=https://example.org/pic.png />"}',
  );
  await expect(saveClipAsComponentTemplate({ ...test.input, clipId: 'end' })).rejects.toThrow();
  expect(existsSync(test.configDir)).toBe(false);
});

it('允许首帧淡入 opacity:0 的合法 HTML 画面保存，但仍严格拦截不受控 CSS 动画与外链资源', async () => {
  writeFileSync(
    test.source,
    'export function renderFrame({progress}) { const o = Math.min(1, progress * 4); return { html: `<div style="opacity:${o}">淡入标题</div>`, css: "", opaqueBackdrop: true }; }',
  );
  const saved = await saveClipAsComponentTemplate({ ...test.input, id: 'fade_intro' });
  expect(saved.meta.id).toBe('fade_intro');
  writeFileSync(
    test.source,
    'export function renderFrame() { return { html: `<div class="m">动画</div>`, css: ".m { transition: opacity 1s; }", opaqueBackdrop: true }; }',
  );
  await expect(saveClipAsComponentTemplate({ ...test.input, id: 'bad_motion' })).rejects.toThrow();
});
