import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AssetUnderstandingSchema,
  BUILTIN_HTML_TEMPLATE_METAS,
  BUILTIN_STYLE_KITS,
  ClipSchema,
  ComponentTemplateMetaSchema,
  CONTAINER_TEMPLATE_IDS,
  DirectorBlueprintSchema,
  isContainerTemplateId,
  isOverlayTemplateId,
  NEWS_PRODUCT_OVERLAY_IDS,
  SCENE_TEMPLATE_CATALOG,
  SCENE_TEMPLATE_IDS,
  TemplateToolSchemas,
  TICKS_PER_SECOND,
  type TemplateCatalogProvider,
  type TemplateSource,
} from '@linetest/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { coreDomain } from '../../../infra/ports.js';
import { prepareLayoutAudit } from '../../media/index.js';
import {
  buildWorkTemplate,
  createBuiltinLegacyProvider,
  TemplateRegistry,
  TemplateThumbnailCache,
  UserTemplateCatalogProvider,
} from '../index.js';

it('带模板标识的 HTML 叠层在实拍画面上按半秒区间取样', async () => {
  const work = coreDomain.create('构图采样', '16:9');
  const sha256 = 'a'.repeat(64);
  const range = { startTick: 0, endTick: TICKS_PER_SECOND };
  work.assets.push({
    id: 'video',
    kind: 'video',
    sha256,
    licenseStatus: 'unconfirmed',
    location: { kind: 'archived', path: 'assets/video.mp4' },
  });
  for (const track of work.tracks.slice(0, 2)) {
    const payload =
      track.kind === 'main'
        ? { kind: 'media', assetId: 'video' }
        : {
            kind: 'custom_scene',
            runtime: 'html',
            templateId: 'html_talking_tech_hud',
            path: 'scenes/test.ts',
          };
    track.clips.push(
      ClipSchema.parse({
        id: track.id,
        title: track.title,
        range,
        activeTakeId: 'take',
        takes: [{ id: 'take', label: '测试', payload }],
      }),
    );
  }
  const source = AssetUnderstandingSchema.parse({
    analyzerRevision: 1,
    sha256,
    kind: 'video',
    analyzedAt: '2026-01-01T00:00:00Z',
    shots: [
      {
        ...range,
        index: 0,
        score: 0,
        composition: { faceCount: 0, faces: [], text: [], subjects: [], emptyArea: null },
      },
    ],
    keyframes: [{ shotIndex: 0, tick: 0, sha256, file: 'keyframes/shot-0000.jpg' }],
    audio: { hasAudio: false },
    transcript: { status: 'no_audio' },
  });
  const { audit } = await prepareLayoutAudit(work, coreDomain.resolve(work), {
    sources: new Map([['video', source]]),
  });
  expect(audit.sampleFrames(new Set([0]))).toEqual([0, 7, 22]);
});

const component = ComponentTemplateMetaSchema.parse({
  ...BUILTIN_HTML_TEMPLATE_METAS[0],
  id: 'local_title',
  name: '个人片头',
  tagline: '柔光渐入',
  tags: ['海盐'],
  description: '突出开篇的关键词',
  supportedAspectRatios: ['9:16'],
});
const blueprint = DirectorBlueprintSchema.parse({
  id: 'opening',
  name: '开场配方',
  tagline: '首句提问',
  description: '抛出疑问引出主题',
  version: '1.0.0',
  license: 'MIT',
  source: 'builtin',
  tags: ['悬念'],
  genre: 'kinetic',
  defaultAspectRatio: '9:16',
  supportedAspectRatios: ['9:16'],
  defaultStyleKitId: 'style_neon_pulse',
  recommendedComponentIds: [component.id],
  beats: [{ role: 'hook', label: '开场', targetSeconds: 3, note: '提出疑问' }],
  directorNotes: '简洁',
  examplePrompt: '用问题开场',
});

function provider(source: TemplateSource, ...ids: string[]): TemplateCatalogProvider {
  return {
    id: source,
    source,
    async listTemplates() {
      return { components: ids.map((id) => ({ ...component, id })), styleKits: [], blueprints: [] };
    },
  };
}

it('31 套旧模板逐套沿用构建器名称、参数、时长和源码，含 6 套新闻产品叠层与 4 套容器', async () => {
  const registry = new TemplateRegistry({ providers: [createBuiltinLegacyProvider()] });
  expect(registry.snapshot().components).toEqual([]);
  const snapshot = await registry.refresh();
  expect(snapshot.components).toHaveLength(31);
  expect(snapshot.components.map((item) => item.id)).toEqual(SCENE_TEMPLATE_IDS);
  expect(snapshot.styleKits).toHaveLength(6);
  expect(snapshot.styleKits).toEqual(BUILTIN_STYLE_KITS);
  expect(snapshot.blueprints).toEqual([]);
  expect(Object.isFrozen(snapshot.components[0]?.defaultProps)).toBe(true);
  expect(Object.isFrozen(snapshot.styleKits[0]?.visualTheme)).toBe(true);
  for (const templateId of SCENE_TEMPLATE_IDS) {
    const built = buildWorkTemplate(templateId, undefined, undefined, templateId);
    const overlay = isOverlayTemplateId(templateId) || isContainerTemplateId(templateId);
    const expected = SCENE_TEMPLATE_CATALOG.find((entry) => entry.id === templateId);
    const meta = registry.resolveComponent(templateId);
    expect(meta).toMatchObject({
      id: templateId,
      source: 'builtin',
      legacySceneTemplateId: templateId,
      name: built.meta.label,
      defaultDurationTicks: built.meta.durationTicks,
      runtime: built.meta.runtime,
      supportedAspectRatios: ['16:9', '9:16'],
      defaultProps: built.defaultProps,
      opaqueBackdrop: !overlay,
      trackPreference: overlay ? 'overlay' : 'main',
    });
    if (expected) expect(meta?.description).toBe(expected.description);
    const result = registry.materializeComponent({ templateId });
    expect(result).toMatchObject({
      source: built.code,
      runtime: built.meta.runtime,
      props: built.storedProps,
      durationTicks: built.meta.durationTicks,
      opaqueBackdrop: !overlay,
    });
    if ('layout' in built) expect(result.layout).toEqual(built.layout);
  }
  for (const id of [...NEWS_PRODUCT_OVERLAY_IDS, ...CONTAINER_TEMPLATE_IDS]) {
    expect(registry.inspect('component', id)).toMatchObject({
      category: isContainerTemplateId(id) ? 'container' : 'overlay',
      description: expect.stringMatching(/[一-龥]/),
    });
  }
});

it('来源由提供器决定，同名条目按个人、模板包、内置、远端顺序去重，摘要先返回个人结果', async () => {
  const registry = new TemplateRegistry({
    providers: [
      provider('remote', 'canvas_metric_hero', 'remote_only', 'canvas_chapter_title'),
      createBuiltinLegacyProvider({ htmlComponents: [component], blueprints: [blueprint] }),
      provider('pack', component.id, 'canvas_chapter_title'),
      provider('user', component.id),
    ],
  });
  const snapshot = await registry.refresh();
  expect(snapshot.components).toHaveLength(33);
  expect(registry.resolveComponent('canvas_metric_hero')?.source).toBe('builtin');
  expect(registry.resolveComponent('canvas_chapter_title')?.source).toBe('pack');
  expect(registry.resolveComponent('remote_only')?.source).toBe('remote');
  expect(registry.inspect('component', component.id)).toEqual({ ...component, source: 'user' });
  expect(registry.inspect('style_kit', 'style_deep_space')).toEqual(BUILTIN_STYLE_KITS[0]);
  expect(registry.inspect('blueprint', blueprint.id)).toEqual(blueprint);
  expect(registry.inspect('component', blueprint.id)).toBeUndefined();
  const results = registry.search({});
  expect(results.items).toHaveLength(5);
  // 8 个退居历史兼容集的内置旧画件不参与新建搜索，但仍可通过 resolveComponent/inspect 识别打开旧工程。
  expect(results.total).toBe(32);
  expect(results.items[0]).toMatchObject({ id: component.id, userPriority: true, source: 'user' });
  expect(results.items[1]?.userPriority).toBe(false);
  expect(results.items[0]).not.toHaveProperty('defaultProps');
  expect(TemplateToolSchemas.search_templates.output.parse(results)).toEqual(results);
  expect(registry.search({ query: 'canvas_wish_pond_stage' }).total).toBe(0);
  expect(registry.resolveComponent('canvas_wish_pond_stage')?.catalogTier).toBe('legacy');
  // 多词分词 AND 检索与无 kind 时的多层级均衡召回（含配方、风格包与画件）。
  expect(registry.search({ query: '深空 原理' }).items[0]?.id).toBe('style_deep_space');
  const balanced = registry.search({ genre: 'kinetic', limit: 5 });
  expect(new Set(balanced.items.map((item) => item.kind))).toEqual(
    new Set(['blueprint', 'style_kit', 'component']),
  );
  expect(registry.search({ limit: 12 }).items).toHaveLength(12);
  expect(() => registry.search({ limit: 13 })).toThrow();
  for (const query of ['LOCAL_Title', '个人片头', '柔光', '开篇', '海盐']) {
    expect(
      registry.search({
        query,
        source: 'user',
        aspectRatio: '9:16',
        genre: 'kinetic',
        kind: 'component',
      }).total,
    ).toBe(1);
  }
  expect(registry.search({ source: 'user', aspectRatio: '16:9' }).total).toBe(0);
  expect(registry.search({ source: 'user', genre: 'news' }).total).toBe(0);
  expect(registry.search({ kind: 'style_kit', limit: 1, aspectRatio: '16:9' })).toMatchObject({
    items: [{ kind: 'style_kit' }],
    total: 6,
  });
  expect(registry.search({ kind: 'blueprint', genre: 'kinetic' })).toMatchObject({
    items: [{ id: blueprint.id, genres: ['kinetic'] }],
    total: 1,
  });
});

it('多源并行读取，慢刷新不能覆盖较新的快照，非法元数据也不发布', async () => {
  let finish: (() => void) | undefined;
  const slow = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const listTemplates = vi
    .fn<TemplateCatalogProvider['listTemplates']>()
    .mockReturnValueOnce(slow.then(() => provider('remote', 'older').listTemplates()))
    .mockResolvedValueOnce(await provider('remote', 'newer').listTemplates())
    .mockResolvedValueOnce({
      components: [{ ...component, defaultProps: { path: '/tmp/test' } }],
      styleKits: [],
      blueprints: [],
    });
  const second = provider('pack', 'second');
  const spy = vi.spyOn(second, 'listTemplates');
  const registry = new TemplateRegistry({
    providers: [{ ...provider('remote'), listTemplates }, second],
  });
  const pending = registry.refresh();
  expect(spy).toHaveBeenCalledOnce();
  const current = await registry.refresh();
  finish?.();
  await pending;
  expect(registry.snapshot()).toBe(current);
  await expect(registry.refresh()).rejects.toThrow('路径');
  expect(registry.snapshot()).toBe(current);
});

it('HTML 物化器按原签名接收参数，旧模板保留变量，未知 ID 诚实失败', () => {
  const html = {
    runtime: 'html',
    source: 'export function renderFrame() {}',
    props: {},
    durationTicks: 120000,
    opaqueBackdrop: false,
  } as const;
  const htmlMaterializer = vi.fn((id: string) => (id === component.id ? html : undefined));
  const registry = new TemplateRegistry({ providers: [], htmlMaterializer });
  const props = { title: { $var: 'name' } };
  const variables = [{ id: 'name', label: '标题', value: '片头' }];
  const input = { templateId: component.id, props, variables, clipTitle: '开篇' };
  expect(registry.materializeComponent(input)).toBe(html);
  expect(htmlMaterializer).toHaveBeenCalledWith(component.id, props, variables, '开篇');
  expect(
    registry.materializeComponent({ ...input, templateId: 'canvas_chapter_title' }).props,
  ).toMatchObject(props);
  expect(() => registry.materializeComponent({ templateId: 'unknown_id' })).toThrow(
    '未找到可物化的画件模板：unknown_id',
  );
});

let root: string;
let config: string;
let templates: string;
let cacheDir: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-registry-')));
  config = join(root, 'config');
  templates = join(config, 'templates');
  cacheDir = join(root, 'thumbnails');
  vi.stubEnv('LINETEST_CONFIG_DIR', config);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const code = 'export function renderFrame(ctx) { return ctx.props.title; }';

function writeComponent(id: string, extra: Record<string, unknown> = {}) {
  const dir = join(templates, 'components', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...component, id, ...extra }));
  writeFileSync(join(dir, 'scene.ts'), code);
  return dir;
}

it('个人模板目录缺失不创建；三类清单来源不可伪造，单项损坏和嵌套绝对路径隔离', async () => {
  const warn = vi.fn();
  const userProvider = new UserTemplateCatalogProvider(undefined, warn);
  const registry = new TemplateRegistry({
    providers: [createBuiltinLegacyProvider(), userProvider],
  });
  expect(await userProvider.listTemplates()).toEqual({
    components: [],
    styleKits: [],
    blueprints: [],
  });
  expect(existsSync(config)).toBe(false);
  writeComponent(component.id);
  writeComponent('absolute', { defaultProps: { nested: [join(root, 'private.ts')] } });
  writeComponent('win_path', { description: '文件位于 C:\\private\\scene.ts' });
  writeComponent('embedded', { description: '读自/Users/demo/scene.ts' });
  writeComponent('traversal', { sourceFile: '../local_title/scene.ts' });
  writeComponent('mismatch', { id: 'spoof' });
  writeComponent('oversize', { description: 'x'.repeat(512 * 1024) });
  const huge = writeComponent('large_source');
  writeFileSync(join(huge, 'scene.ts'), Buffer.alloc(256 * 1024 + 1, 65));
  const styles = join(templates, 'styles');
  const recipes = join(templates, 'blueprints');
  mkdirSync(styles);
  mkdirSync(recipes);
  writeFileSync(join(styles, 'broken.json'), '{');
  writeFileSync(
    join(styles, 'my_style.json'),
    JSON.stringify({
      ...BUILTIN_STYLE_KITS[0],
      id: 'my_style',
      license: 'https://example.org/license',
    }),
  );
  writeFileSync(join(recipes, blueprint.id + '.json'), JSON.stringify(blueprint));
  const snapshot = await registry.refresh();
  expect(registry.search({ source: 'user' }).items.map((item) => item.id)).toEqual([
    component.id,
    'my_style',
    blueprint.id,
  ]);
  expect(registry.search({ limit: 3 }).items.every((item) => item.userPriority)).toBe(true);
  expect(registry.resolveBlueprint(blueprint.id)?.source).toBe('user');
  expect(registry.resolveStyleKit('my_style')?.source).toBe('user');
  expect(warn).toHaveBeenCalledTimes(8);
  expect(JSON.stringify([snapshot, warn.mock.calls])).not.toContain(root);
  expect(JSON.stringify(snapshot)).not.toContain(code);
  expect(userProvider.resolveUserComponentSource('../local_title')).toBeUndefined();
  expect(userProvider.resolveUserComponentSource('large_source')).toBeUndefined();
});

it('根、分类、画件目录、清单、源码软链和硬链都不能读取，物化重新校验', async () => {
  const user = new UserTemplateCatalogProvider(config, vi.fn());
  const dir = writeComponent(component.id);
  const manifest = join(dir, 'manifest.json');
  const outside = join(root, 'other.ts');
  writeFileSync(outside, 'private');
  const symlinked = writeComponent('linked_json');
  rmSync(join(symlinked, 'manifest.json'));
  fixtureLink(manifest, join(symlinked, 'manifest.json'));
  fixtureLink(dir, join(templates, 'components', 'linked_dir'), 'dir');
  const hard = writeComponent('linked_source');
  rmSync(join(hard, 'scene.ts'));
  linkSync(outside, join(hard, 'scene.ts'));
  expect((await user.listTemplates()).components.map((meta) => meta.id)).toEqual([component.id]);
  expect(user.resolveUserComponentSource(component.id)?.source).toBe(code);
  rmSync(join(dir, 'scene.ts'));
  fixtureLink(outside, join(dir, 'scene.ts'));
  expect(user.resolveUserComponentSource(component.id)).toBeUndefined();
  expect((await user.listTemplates()).components).toEqual([]);
  const outsideTemplates = join(root, 'outside');
  const source = join(outsideTemplates, 'components', component.id);
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'manifest.json'), JSON.stringify(component));
  writeFileSync(join(source, 'scene.ts'), code);
  rmSync(join(templates, 'components'), { recursive: true });
  fixtureLink(join(outsideTemplates, 'components'), join(templates, 'components'), 'dir');
  expect(user.resolveUserComponentSource(component.id)).toBeUndefined();
  rmSync(templates, { recursive: true });
  fixtureLink(outsideTemplates, templates, 'dir');
  expect((await user.listTemplates()).components).toEqual([]);
});

it('个人画件先于 HTML 命中，字段默认值与用户参数按声明类型、必填和范围校验', async () => {
  const id = 'user_scene';
  const dir = writeComponent(id, {
    sourceFile: 'view.ts',
    defaultProps: { color: '#aa33bb' },
    propsFields: [
      { key: 'title', label: '标题', required: true, type: 'string' },
      { key: 'color', label: '颜色', required: true, type: 'color' },
      {
        key: 'count',
        label: '数量',
        required: true,
        type: 'number',
        min: 1,
        max: 5,
        defaultValue: 2,
      },
      { key: 'options', label: '选项', required: false, type: 'string_list' },
      { key: 'side', label: '方向', required: false, type: 'enum', options: ['left', 'right'] },
      { key: 'show', label: '显示', required: false, type: 'boolean' },
    ],
  });
  writeFileSync(join(dir, 'view.ts'), code + '\n');
  const htmlMaterializer = vi.fn();
  const registry = new TemplateRegistry({
    providers: [],
    userProvider: new UserTemplateCatalogProvider(config),
    htmlMaterializer,
  });
  const materialize = (props: Record<string, unknown>) =>
    registry.materializeComponent({
      templateId: id,
      props,
      variables: [{ id: 'title', label: '文案', value: '开场' }],
    });
  expect(materialize({ title: { $var: 'title' } })).toMatchObject({
    runtime: 'html',
    source: code + '\n',
    props: { title: { $var: 'title' }, color: '#aa33bb', count: 2 },
  });
  expect(() => materialize({})).toThrow('标题');
  for (const invalid of [
    { count: 0 },
    { count: 6 },
    { color: 'blue' },
    { options: [1] },
    { side: 'no' },
    { show: 0 },
    { extra: 1 },
  ]) {
    expect(() => materialize({ title: '开场', ...invalid })).toThrow();
  }
  expect(htmlMaterializer).not.toHaveBeenCalled();
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const pngUrl = 'data:image/png;base64,' + png.toString('base64');
const spec = {
  templateId: 'title',
  version: '1.0.0',
  aspectRatio: '16:9',
  styleKitId: 'style_warm_film',
  contentHash: 'abc',
} as const;

it('缩略图同键并发只渲染一次，原子落盘跨实例复用，坏图重建，五个键字段均参与失效', async () => {
  const renderFrame = vi.fn(async () => png);
  const cache = new TemplateThumbnailCache({ cacheDir, renderFrame });
  expect(await Promise.all([cache.getOrRender(spec), cache.getOrRender(spec)])).toEqual([
    pngUrl,
    pngUrl,
  ]);
  expect(renderFrame).toHaveBeenCalledOnce();
  const files = readdirSync(cacheDir);
  expect(files).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.png$/)]);
  const path = join(cacheDir, files[0] ?? '');
  expect(readFileSync(path)).toEqual(png);
  expect(await new TemplateThumbnailCache({ cacheDir }).getOrRender(spec)).toBe(pngUrl);
  writeFileSync(path, 'not png');
  expect(new TemplateThumbnailCache({ cacheDir }).getCached(spec)).toBeUndefined();
  expect(await new TemplateThumbnailCache({ cacheDir, renderFrame }).getOrRender(spec)).toBe(
    pngUrl,
  );
  expect(readFileSync(path)).toEqual(png);
  for (const diff of [
    { templateId: 'other' },
    { version: '2.0.0' },
    { aspectRatio: '9:16' } as const,
    { styleKitId: 'style_neon_pulse' },
    { contentHash: 'changed' },
  ]) {
    expect(cache.getCached({ ...spec, ...diff })).toBeUndefined();
  }
  expect(renderFrame).toHaveBeenCalledTimes(2);
});

it('未接通、非 PNG、超限及渲染失败不写盘，缓存不能跟随软链', async () => {
  const renderFrame = vi
    .fn<() => Promise<Uint8Array | undefined>>()
    .mockResolvedValueOnce(Buffer.from('bad'))
    .mockResolvedValueOnce(Buffer.concat([png, Buffer.alloc(256 * 1024)]))
    .mockRejectedValueOnce(new Error('渲染失败'))
    .mockResolvedValue(png);
  const cache = new TemplateThumbnailCache({ cacheDir, renderFrame });
  expect(await new TemplateThumbnailCache({ cacheDir }).getOrRender(spec)).toBeUndefined();
  for (let i = 0; i < 3; i++) expect(await cache.getOrRender(spec)).toBeUndefined();
  expect(existsSync(cacheDir)).toBe(false);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  fixtureLink(outside, cacheDir, 'dir');
  expect(await cache.getOrRender(spec)).toBeUndefined();
  expect(readdirSync(outside)).toEqual([]);
  rmSync(cacheDir);
  expect(await cache.getOrRender(spec)).toBe(pngUrl);
  const path = join(cacheDir, readdirSync(cacheDir)[0] ?? '');
  rmSync(path);
  const external = join(outside, 'data.png');
  writeFileSync(external, png);
  fixtureLink(external, path);
  expect(
    await new TemplateThumbnailCache({ cacheDir, renderFrame }).getOrRender(spec),
  ).toBeUndefined();
});

it('刷新只挂接已缓存的首帧，个人源码变动或配方风格变化使旧图失效', async () => {
  const dir = writeComponent(component.id);
  const renderFrame = vi.fn(async () => png);
  const cache = new TemplateThumbnailCache({ cacheDir, renderFrame });
  // 外部来源的元数据键序可以与契约解析后的快照不同。
  const { license, ...recipe } = blueprint;
  const registry = new TemplateRegistry({
    providers: [
      new UserTemplateCatalogProvider(config),
      createBuiltinLegacyProvider({ blueprints: [{ ...recipe, license }] }),
    ],
    thumbnailCache: cache,
  });
  const first = await registry.refresh();
  expect(renderFrame).not.toHaveBeenCalled();
  const meta = first.components.find((item) => item.id === component.id);
  if (!meta) throw new Error('个人画件缺失');
  await cache.getOrRender(registry.thumbnailSpec(meta));
  await cache.getOrRender(registry.thumbnailSpec(blueprint));
  const second = await registry.refresh();
  expect(second.components[0]?.thumbnailDataUrl).toBe(pngUrl);
  expect(second.blueprints[0]?.thumbnailDataUrl).toBe(pngUrl);
  expect(
    cache.getCached(registry.thumbnailSpec({ ...blueprint, defaultStyleKitId: 'other' })),
  ).toBeUndefined();
  writeFileSync(join(dir, 'scene.ts'), code + '\n');
  expect((await registry.refresh()).components[0]?.thumbnailDataUrl).toBeUndefined();
  expect(renderFrame).toHaveBeenCalledTimes(2);
});

it('内存命中提升最近使用顺序，第 201 张只淘汰最久未使用的一张', async () => {
  const cache = new TemplateThumbnailCache({ cacheDir, renderFrame: async () => png });
  const frame = (index: number) => ({ ...spec, contentHash: String(index) });
  for (let i = 0; i < 200; i++) await cache.getOrRender(frame(i));
  expect(cache.getCached(frame(0))).toBe(pngUrl);
  await cache.getOrRender(frame(200));
  rmSync(cacheDir, { recursive: true });
  expect(cache.getCached(frame(1))).toBeUndefined();
  expect(cache.getCached(frame(0))).toBe(pngUrl);
  expect(cache.getCached(frame(2))).toBe(pngUrl);
  expect(cache.getCached(frame(200))).toBe(pngUrl);
});
