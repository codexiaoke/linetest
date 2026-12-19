import { expect, it } from 'vitest';
import {
  ApplyStyleKitCommandSchema,
  BUILTIN_HTML_TEMPLATE_IDS,
  BUILTIN_HTML_TEMPLATE_METAS,
  BUILTIN_STYLE_KITS,
  BuiltinHtmlTemplateIdSchema,
  BuiltinStyleKitIdSchema,
  ComponentTemplateMetaSchema,
  CourseStyleTemplateSchema,
  createEmptyTemplateCatalogSnapshot,
  CustomSceneSchema,
  DesktopRequestSchema,
  findBuiltinStyleKit,
  formatSceneTemplateHeader,
  isBuiltinHtmlTemplateId,
  isStageTemplateId,
  parseSceneTemplateHeader,
  ProposedCommandSchema,
  resolveTemplateProps,
  SCENE_TEMPLATE_IDS,
  SceneTemplateIdSchema,
  StyleKitSchema,
  TemplateCatalogSnapshotSchema,
  TemplateIdSchema,
  TemplatePackManifestSchema,
  TemplatePropFieldSchema,
  TemplateToolSchemas,
  VideoToolSchemas,
  WorkbenchSnapshotSchema,
  WorkCommandSchema,
  WorkDocumentSchema,
} from '../src/index.js';
import { card, emptySnapshot, staged, work } from './fixtures.js';

const metadata = {
  id: 'user_title-a',
  name: '标题',
  tagline: '节奏开场',
  description: '按节拍展示标题',
  version: '1.2.0-beta.3+build.5',
  license: 'MIT',
  source: 'user',
  tags: ['开场'],
};
const component = {
  ...metadata,
  category: 'kinetic',
  genres: ['kinetic'],
  runtime: 'html',
  opaqueBackdrop: true,
  trackPreference: 'main',
  supportedAspectRatios: ['16:9'],
  defaultDurationTicks: 180_000,
};
const styleKitId = 'style_deep_space';

it('旧模板、HTML 和个人模板共享安全标识及源码头，旧版枚举与舞台白名单保持独立', () => {
  expect(SCENE_TEMPLATE_IDS).toHaveLength(31);
  expect(new Set(BUILTIN_HTML_TEMPLATE_IDS).size).toBe(32);
  expect(BUILTIN_HTML_TEMPLATE_METAS.map((item) => item.id)).toEqual(BUILTIN_HTML_TEMPLATE_IDS);
  for (const item of BUILTIN_HTML_TEMPLATE_METAS) {
    expect(ComponentTemplateMetaSchema.parse(item).runtime).toBe('html');
    expect(item.opaqueBackdrop).toBe(item.trackPreference === 'main');
    expect(BuiltinHtmlTemplateIdSchema.parse(item.id)).toBe(item.id);
    expect(isBuiltinHtmlTemplateId(item.id)).toBe(true);
    expect(SceneTemplateIdSchema.safeParse(item.id).success).toBe(false);
  }
  expect(isBuiltinHtmlTemplateId('html_future')).toBe(false);
  expect(isStageTemplateId('canvas_chapter_title')).toBe(true);
  expect(isStageTemplateId('canvas_not_registered')).toBe(false);
  for (const templateId of [...SCENE_TEMPLATE_IDS, ...BUILTIN_HTML_TEMPLATE_IDS, component.id]) {
    expect(TemplateIdSchema.parse(templateId)).toBe(templateId);
    expect(CustomSceneSchema.parse({ ...staged, templateId }).templateId).toBe(templateId);
    expect(parseSceneTemplateHeader(formatSceneTemplateHeader(templateId, 5))).toEqual({
      templateId,
      runtimeVersion: 5,
    });
  }
  for (const id of ['', 'a', '_bad', 'A1', 'a'.repeat(65), 'user../dir', 'x\ny']) {
    expect(TemplateIdSchema.safeParse(id).success).toBe(false);
    expect(() => formatSceneTemplateHeader(id)).toThrow();
    expect(parseSceneTemplateHeader(`// @linetest-template ${id}@1`)).toBeNull();
  }
});

it('画件拒绝额外字段、错误版本和非图片缩略图', () => {
  expect(ComponentTemplateMetaSchema.parse(component)).toEqual({
    ...component,
    propsFields: [],
    defaultProps: {},
  });
  for (const thumbnailDataUrl of ['data:image/png;base64,YQ==', 'data:image/webp;base64,YQ==']) {
    expect(
      ComponentTemplateMetaSchema.parse({ ...component, thumbnailDataUrl }).thumbnailDataUrl,
    ).toBe(thumbnailDataUrl);
  }
  for (const extra of [
    { version: '1.1' },
    { version: '1.0.0-01' },
    { source: 'disk' },
    { code: 'run()' },
    { thumbnailDataUrl: '/private/file.png' },
    { thumbnailDataUrl: 'data:image/svg+xml;base64,YQ==' },
    { thumbnailDataUrl: 'data:image/png;base64,###' },
    { supportedAspectRatios: [] },
  ]) {
    expect(ComponentTemplateMetaSchema.safeParse({ ...component, ...extra }).success).toBe(false);
  }
  const field = { key: 'count', label: '数量', type: 'number', required: true, min: 1, max: 10 };
  expect(TemplatePropFieldSchema.parse({ ...field, defaultValue: 2 }).defaultValue).toBe(2);
  for (const defaultValue of ['2', 11, { value: 1 }])
    expect(TemplatePropFieldSchema.safeParse({ ...field, defaultValue }).success).toBe(false);
});

it('全部内置风格均可独立检索，预览色与实际主题一致', () => {
  const presets = {
    style_deep_space: 'cyber_dark',
    style_warm_editorial: 'editorial_warm',
    style_warm_film: 'draft_paper',
    style_engineering_blueprint: 'blueprint',
    style_swiss_minimal: undefined,
    style_neon_pulse: undefined,
    style_riso: undefined,
    style_beacon: undefined,
    style_citrus: undefined,
    style_arcade: undefined,
    style_prism: undefined,
    style_rally: undefined,
    style_ink: undefined,
    style_bloom: undefined,
    style_orbit: undefined,
    style_folio: undefined,
    style_radio: undefined,
    style_mosaic: undefined,
    style_gauge: undefined,
    style_trace: undefined,
    style_diff: undefined,
    style_bisect: undefined,
    style_queue: undefined,
    style_branch: undefined,
    style_retrieval: undefined,
  };
  expect(BUILTIN_STYLE_KITS.map(({ id }) => id)).toEqual(Object.keys(presets));
  for (const [id, preset] of Object.entries(presets)) {
    const kit = StyleKitSchema.parse(findBuiltinStyleKit(id));
    expect(BuiltinStyleKitIdSchema.parse(id)).toBe(id);
    expect(kit.source).toBe('builtin');
    const { background, surface, foreground, accent, presetId } = kit.visualTheme;
    expect(presetId).toBe(preset);
    expect(surface).toBeDefined();
    expect(kit.palettePreview).toEqual({ background, surface, foreground, accent });
    expect(kit.transitionPalette?.length).toBeGreaterThanOrEqual(3);
    expect(
      StyleKitSchema.safeParse({ ...kit, audioPackage: { ...kit.audioPackage, duckingGainDb: 1 } })
        .success,
    ).toBe(false);
  }
  expect(findBuiltinStyleKit('user_other')).toBeUndefined();
  expect(BuiltinStyleKitIdSchema.safeParse('user_other').success).toBe(false);
});

it('目录默认空态，嵌套默认值也深冻结且不允许本机目录', () => {
  const empty = WorkbenchSnapshotSchema.parse(emptySnapshot).templates;
  expect(empty).toEqual(createEmptyTemplateCatalogSnapshot());
  expect(Object.isFrozen(empty.components)).toBe(true);
  const catalog = {
    components: [{ ...component, defaultProps: { lines: ['合成标题'] } }],
    styleKits: BUILTIN_STYLE_KITS,
    updatedAt: '2026-12-01T00:00:00Z',
  };
  const snapshot = TemplateCatalogSnapshotSchema.parse(catalog);
  const defaults: unknown = snapshot.components[0]?.defaultProps;
  if (!defaults || typeof defaults !== 'object' || !('lines' in defaults))
    throw new Error('缺少模板默认标题');
  expect(defaults.lines).toEqual(['合成标题']);
  expect(Object.isFrozen(defaults.lines)).toBe(true);
  expect(Object.isFrozen(snapshot.styleKits[0]?.visualTheme)).toBe(true);
  expect(
    TemplateCatalogSnapshotSchema.safeParse({ ...catalog, userTemplatesDirectory: undefined })
      .success,
  ).toBe(false);
  expect(
    WorkbenchSnapshotSchema.safeParse({
      ...emptySnapshot,
      templates: { ...catalog, userTemplatesDirectory: '/private/templates' },
    }).success,
  ).toBe(false);
});

it('模板包只引用包内 JSON 声明，拒绝可执行入口、绝对路径和目录穿越', () => {
  const manifest = {
    schemaVersion: 1,
    id: 'pack_demo',
    name: '演示',
    version: '1.0.0',
    license: 'Custom',
    components: ['components/title.json'],
    styleKits: [],
  };
  expect(TemplatePackManifestSchema.parse(manifest)).toEqual(manifest);
  for (const file of [
    '../x.json',
    '/x.json',
    'C:/x.json',
    'a/%2e%2e/b.json',
    'https://example.org/a.json',
    'entry.js',
  ])
    expect(TemplatePackManifestSchema.safeParse({ ...manifest, components: [file] }).success).toBe(
      false,
    );
  expect(TemplatePackManifestSchema.safeParse({ ...manifest, main: 'run.js' }).success).toBe(false);
});

it.each(['html_kinetic_headline', component.id])(
  '新模板 %s 可绑定文字数值，不能绑定控制字段或整个参数表',
  (id) => {
    const vars = [
      { id: 'word', label: '标题', value: '缓存' },
      { id: 'num', label: '数量', value: 2 },
    ];
    const title = { $var: 'word' };
    const props = { title, lines: [{ count: { $var: 'num' } }] };
    expect(resolveTemplateProps(id, props, vars)).toEqual({ title: '缓存', lines: [{ count: 2 }] });
    expect(resolveTemplateProps(undefined, props, vars)).toBe(props);
    expect(() => resolveTemplateProps(id, { nested: { placement: title } }, vars)).toThrow(
      /不是可绑定/,
    );
    expect(() => resolveTemplateProps(id, { cells: [[title]] }, vars)).toThrow(/不是可绑定/);
    expect(() => resolveTemplateProps(id, title, vars)).toThrow(/不是可绑定/);
    expect(() => resolveTemplateProps('canvas_chapter_title', { lines: [title] }, vars)).toThrow(
      /舞台参数/,
    );
    const input = { summary: '插入标题', templateId: id, props, atSec: 0 };
    expect(VideoToolSchemas.write_scene.input.parse(input)).toMatchObject(input);
  },
);

it('作品与课程可选记录模板标识，换肤命令可制卡但不能经工作台直接写入', () => {
  const templateContext = { styleKitId };
  expect(WorkDocumentSchema.parse(work)).not.toHaveProperty('templateContext');
  expect(WorkDocumentSchema.parse({ ...work, templateContext }).templateContext).toEqual(
    templateContext,
  );
  const { aspectRatio, fps, visualTheme } = work;
  expect(
    CourseStyleTemplateSchema.parse({ aspectRatio, fps, visualTheme, styleKitId }).styleKitId,
  ).toBe(styleKitId);
  const command = { type: 'apply_style_kit', styleKitId, visualTheme, styleKitName: ' 深空流光 ' };
  for (const schema of [ApplyStyleKitCommandSchema, ProposedCommandSchema, WorkCommandSchema]) {
    expect(schema.parse(command)).toMatchObject({ styleKitName: '深空流光' });
    expect(
      schema.safeParse({ ...command, preferredTransition: { type: 'fade', durationTicks: -1 } })
        .success,
    ).toBe(false);
    expect(schema.safeParse({ ...command, bypassLock: true }).success).toBe(false);
  }
  expect(DesktopRequestSchema.safeParse({ type: 'command', command }).success).toBe(false);
  expect(DesktopRequestSchema.safeParse({ type: 'commands', commands: [command] }).success).toBe(
    false,
  );
  for (const request of [
    { type: 'create_work', ...templateContext, title: '讲解' },
    { type: 'apply_style_kit', styleKitId, applyTransitions: true, applyAudioMix: false },
    {
      type: 'insert_component_template',
      templateId: component.id,
      trackId: 'main',
      startTick: 0,
      props: { title: '缓存' },
    },
    { type: 'refresh_template_catalog' },
  ]) {
    expect(DesktopRequestSchema.parse(request)).toEqual(request);
    expect(DesktopRequestSchema.safeParse({ ...request, code: 'run()' }).success).toBe(false);
  }
});

it('导演通过作品检查查询模板，检索标记来源及用户优先级，查看返回完整元数据', () => {
  const {
    search_templates: search,
    inspect_template: inspect,
    apply_style_kit: apply,
  } = TemplateToolSchemas;
  for (const name of Object.keys(TemplateToolSchemas))
    expect(VideoToolSchemas).not.toHaveProperty(name);
  expect(search.input.parse({})).toEqual({ limit: 5 });
  expect(
    search.input.parse({ genre: 'kinetic', aspectRatio: '16:9', source: 'user', limit: 12 }).limit,
  ).toBe(12);
  for (const limit of [0, 13, 2.5]) expect(search.input.safeParse({ limit }).success).toBe(false);
  const { id, name, tagline, source } = component;
  const item = { kind: 'component', id, name, tagline, source, userPriority: true };
  const result = { items: [item], total: 1 };
  expect(search.output.parse(result)).toEqual(result);
  expect(
    VideoToolSchemas.inspect_work.output.parse({ templates: result, template: component }),
  ).toMatchObject({ templates: result, template: component });
  for (const field of ['source', 'userPriority'])
    expect(
      search.output.safeParse({ items: [{ ...item, [field]: undefined }], total: 1 }).success,
    ).toBe(false);
  expect(inspect.input.parse({ kind: item.kind, id })).toEqual({ kind: item.kind, id });
  expect(inspect.output.parse(component)).toMatchObject({ propsFields: [], defaultProps: {} });
  expect(inspect.output.parse(BUILTIN_STYLE_KITS[0])).toEqual(BUILTIN_STYLE_KITS[0]);
  const request = {
    styleKitId,
    applyTransitions: false,
    applyAudioMix: true,
    supersedesCardId: 'previous',
  };
  expect(apply.input.parse(request)).toEqual(request);
  expect(apply.input.safeParse({ ...request, visualTheme: work.visualTheme }).success).toBe(false);
  expect(apply.output.parse({ card })).toMatchObject({ card });
});

it('新建、作品清单、目录和模板包均拒绝已移除的成片配方字段', () => {
  const blueprintId = 'bp_demo';
  expect(
    DesktopRequestSchema.safeParse({ type: 'create_work', title: '旅行', blueprintId }).success,
  ).toBe(false);
  expect(WorkDocumentSchema.safeParse({ ...work, templateContext: { blueprintId } }).success).toBe(
    false,
  );
  expect(
    TemplateCatalogSnapshotSchema.safeParse({ components: [], styleKits: [], blueprints: [] })
      .success,
  ).toBe(false);
  expect(
    DesktopRequestSchema.safeParse({
      type: 'export_template_pack',
      name: '作品',
      styleKitIds: [styleKitId],
      blueprintIds: [],
    }).success,
  ).toBe(false);
});
