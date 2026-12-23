import { expect, it } from 'vitest';
import {
  CustomSceneSchema,
  ExportPreflightIssueSchema,
  formatSceneTemplateHeader,
  parseSceneTemplateHeader,
  ProposedCommandSchema,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  stripSceneTemplateHeader,
  VideoToolSchemas,
} from '../src/index.js';
import { asset, card, clip, move } from './fixtures.js';

it('智能体不能借新增片段设置定稿锁或指定素材授权状态', () => {
  const command = { type: 'add_clip', trackId: 'voiceover', clip };
  expect(ProposedCommandSchema.parse(command)).toEqual(command);
  for (const locks of [
    { locked: true, elementIds: [] },
    { locked: false, elementIds: ['element'] },
  ])
    expect(() => ProposedCommandSchema.parse({ ...command, clip: { ...clip, locks } })).toThrow(
      '智能体不能设置定稿锁',
    );
  const provenance = [
    { id: 'source', source: { kind: 'asset', assetId: asset.id }, licenseStatus: 'owned' },
  ];
  expect(() => ProposedCommandSchema.parse({ ...command, clip: { ...clip, provenance } })).toThrow(
    '智能体不得指定素材授权状态',
  );
});

it('模板版本标记、CustomSceneSchema.templateId 与预检提示兼容旧作品', () => {
  expect(SCENE_TEMPLATE_RUNTIME_VERSION).toBeGreaterThanOrEqual(2);
  const header = formatSceneTemplateHeader('principle_matrix_grid');
  expect(header).toBe(
    `// @linetest-template principle_matrix_grid@${SCENE_TEMPLATE_RUNTIME_VERSION}`,
  );
  expect(parseSceneTemplateHeader(`${header}\nexport function renderFrame() {}`)).toEqual({
    templateId: 'principle_matrix_grid',
    runtimeVersion: SCENE_TEMPLATE_RUNTIME_VERSION,
  });
  expect(
    parseSceneTemplateHeader('\uFEFF// @linetest-template canvas_chapter_title@1\r\ncode'),
  ).toEqual({
    templateId: 'canvas_chapter_title',
    runtimeVersion: 1,
  });
  expect(parseSceneTemplateHeader('export function renderFrame() {}')).toBeNull();
  expect(parseSceneTemplateHeader('// @linetest-template principle_matrix_grid@0\n')).toBeNull();
  expect(stripSceneTemplateHeader(`${header}\nconst x = 1;\n`)).toBe('const x = 1;\n');
  expect(stripSceneTemplateHeader('const x = 1;\n')).toBe('const x = 1;\n');

  // 旧作品缺少 templateId 仍可通过 CustomSceneSchema；新作品允许记录合法 templateId
  expect(
    CustomSceneSchema.parse({
      kind: 'custom_scene',
      path: 'scenes/legacy.ts',
      runtime: 'canvas2d',
      props: {},
    }).templateId,
  ).toBeUndefined();
  expect(
    CustomSceneSchema.parse({
      kind: 'custom_scene',
      path: 'scenes/principle_matrix_grid-1.ts',
      runtime: 'canvas2d',
      templateId: 'principle_matrix_grid',
      props: {},
    }).templateId,
  ).toBe('principle_matrix_grid');

  expect(
    ExportPreflightIssueSchema.parse({
      severity: 'warning',
      category: 'outdated_template',
      message: '2 个模板可刷新',
    }).category,
  ).toBe('outdated_template');
});

it('三类提案都可指定方案与待取代卡，撤回仅允许单独操作并说明原因', () => {
  const options = { plan: '片头', supersedesCardId: 'pending' };
  for (const [tool, params] of [
    [VideoToolSchemas.edit_timeline, { ops: [{ op: 'remove_clip', clipId: 'a' }] }],
    [VideoToolSchemas.write_scene, { code: 'code' }],
    [VideoToolSchemas.speak_narration, { clipIds: ['a'] }],
  ] as const) {
    expect(tool.input.parse({ ...options, ...params })).toMatchObject(options);
    expect(tool.input.safeParse({ ...params, supersedesCardId: ' ' }).success).toBe(false);
  }
  const { input, output } = VideoToolSchemas.edit_timeline;
  const withdraw = { withdrawCardId: 'card', reason: '口误' };
  expect(input.parse(withdraw)).toEqual(withdraw);
  const undo = {
    cardId: 'undo',
    shortId: '#undo',
    status: 'pending',
    undoOfCardId: 'card',
    reason: '口误',
  };
  expect(output.parse(undo)).toEqual(undo);
  expect(output.safeParse({ ...undo, status: 'accepted' }).success).toBe(false);
  for (const bad of [
    {},
    { ops: [] },
    { commands: [] },
    { withdrawCardId: 'card' },
    { ...withdraw, reason: ' ' },
    { ...withdraw, reason: '长'.repeat(401) },
    { ...withdraw, commands: [move] },
    { ops: [{ op: 'remove_clip', clipId: 'a' }], commands: [move] },
  ])
    expect(input.safeParse(bad).success).toBe(false);
});

it('底层命令遵守智能体提案规则，不能借新片段定稿或指定授权', () => {
  const parse = (fields: object) =>
    VideoToolSchemas.edit_timeline.input.parse({
      commands: [{ type: 'add_clip', trackId: 'voiceover', clip: { ...clip, ...fields } }],
    });
  expect(() => parse({})).not.toThrow();
  expect(() => parse({ locks: { locked: true, elementIds: [] } })).toThrow('智能体不能设置定稿锁');
  expect(() =>
    parse({
      provenance: [
        { id: 'src', source: { kind: 'asset', assetId: asset.id }, licenseStatus: 'owned' },
      ],
    }),
  ).toThrow('智能体不得指定素材授权状态');
});

it('写画面区分模板与代码，允许原位改时长与转场，花括号字符串保留原样', () => {
  const { input, output } = VideoToolSchemas.write_scene;
  const args = {
    code: 'code',
    clipId: 'intro',
    title: '片头',
    durationSec: 1.25,
    atSec: 0.2,
    transitionIn: { kind: 'fade', audioLeadSec: -0.2 },
    props: { sample: '{{foo}}' },
  };
  expect(input.parse({ ...args, debug: true })).toEqual({
    ...args,
    clickSound: true,
    runtime: 'html',
  });
  const templateId = 'canvas_chapter_title';
  const props = { title: { $var: 'title' } };
  expect(input.parse({ templateId, props })).toMatchObject({ templateId, props });
  for (const bad of [
    {},
    { ...args, templateId },
    { ...args, props },
    { ...args, durationSec: 0 },
    { ...args, atSec: Infinity },
    { templateId: '../bad' },
    { ...args, transitionIn: { kind: 'fade', durationSec: 5.01 } },
  ])
    expect(input.safeParse(bad).success).toBe(false);
  const receipt = {
    card,
    clipId: 'intro',
    trackId: 'main',
    startSec: 0.2,
    endSec: 1.45,
    stagingPath: 'scenes/.staging/intro.ts',
  };
  expect(output.parse(receipt)).toMatchObject(receipt);
  expect(output.safeParse({ ...receipt, stagingPath: 'scenes/intro.ts' }).success).toBe(false);
});

it('局部修改与源码和模板三选一，保留字面空白和省略的运行时', () => {
  const { input } = VideoToolSchemas.write_scene;
  const clipId = 'intro';
  const edits = [{ find: '  ', replace: '' }];
  const code = 'render';
  const templateId = 'canvas_chapter_title';
  for (const args of [
    {},
    { code, templateId },
    { code, edits },
    { templateId, edits },
    { code, templateId, edits },
  ])
    expect(() => input.parse({ clipId, ...args })).toThrow('code、templateId 与 edits 必须三选一');
  expect(() => input.parse({ edits })).toThrow('edits 只能修改已有画面，请同时传 clipId');
  for (const invalid of [
    [],
    [{ find: '', replace: 'x' }],
    [{ find: 'x' }],
    Array(21).fill(edits[0]),
  ])
    expect(input.safeParse({ clipId, edits: invalid }).success).toBe(false);
  expect(input.parse({ clipId, edits: Array(20).fill(edits[0]) }).edits).toHaveLength(20);
  const parsed = input.parse({ clipId, edits });
  expect(input.parse(parsed)).toStrictEqual({ clipId, edits, clickSound: true });
  expect(input.parse({ clipId, edits, runtime: 'html' }).runtime).toBe('html');
});

it('时间轴按顺序执行秒级切片、修饰、切分、删除与风格操作，更新允许清空修饰', () => {
  const { input, output } = VideoToolSchemas.edit_timeline;
  const media = {
    op: 'place_media',
    assetId: 'a',
    inSec: 0.2,
    outSec: 3,
    atSec: 0,
    speed: 1.25,
    keepAudio: true,
    audioGainDb: -6,
    fit: 'cover',
    transform: { opacity: 0.8 },
    zoom: { target: 'face', mode: 'in_out', scale: 1.2 },
    privacyBlur: { target: 'text', radius: 40 },
    colorGrade: { preset: 'golden_hour', intensity: 0.7 },
    transitionIn: {
      kind: 'push',
      durationSec: 0.25,
      direction: 'left',
      easing: 'spring',
      audioLeadSec: -0.1,
      sfx: 'paper_flip',
    },
  };
  const ops = [
    { ...media, track: 'main' },
    {
      op: 'update_clip',
      clipId: 'a',
      zoom: null,
      privacyBlur: null,
      colorGrade: null,
      transform: null,
      transitionIn: null,
      activeTakeId: 't',
    },
    { op: 'split_clip', clipId: 'b', atSec: 0.75 },
    { op: 'remove_clip', clipId: 'c', ripple: false },
    {
      op: 'set_style',
      aspectRatio: '9:16',
      visualTheme: { accent: '#ff0000' },
      defaultTransition: 'fade',
      gradeIntensity: 1,
      variables: [{ id: 'price', label: '价', value: 1 }],
    },
  ];
  expect(input.parse({ ops: [media, ...ops.slice(1)] })).toEqual({ ops });
  expect(() => input.parse({ ops: [{ ...media, debug: true }] })).toThrow(
    'place_media 不支持字段：debug。',
  );
  expect(output.parse({ card, createdClipIds: ['d'] })).toMatchObject({ createdClipIds: ['d'] });
  for (const fields of [
    { assetId: ' ' },
    { speed: 4.1 },
    { speed: 0.24 },
    { inSec: -1 },
    { atSec: NaN },
    { audioGainDb: 13 },
    { zoom: { scale: 1 } },
    { zoom: { target: { x: 0.9, y: 0, width: 0.2, height: 1 } } },
    { privacyBlur: { radius: 81 } },
    { transitionIn: { kind: 'push', audioLeadSec: 5.01 } },
    { colorGrade: 'missing' },
  ])
    expect(input.safeParse({ ops: [{ ...media, ...fields }] }).success).toBe(false);
  for (const op of [
    { op: 'split_clip', clipId: 'b', atSec: 0 },
    { op: 'set_style', defaultTransition: 'cut' },
    { op: 'unlock_clip', clipId: 'c' },
  ])
    expect(input.safeParse({ ops: [op] }).success).toBe(false);
});

it('旁白支持逐句改稿、只写字幕与真人录音对齐，逐句限制语速、情绪与音高', () => {
  const { input } = VideoToolSchemas.speak_narration;
  const item = {
    clipId: 'a',
    atSec: 0.2,
    durationSec: 1.1,
    text: '台词',
    secondaryText: 'line',
    voice: 'demo',
    speed: 2,
    pitch: -12,
    emotion: 'happy',
  };
  expect(input.parse({ items: [{ ...item, noise: true }], synthesize: false })).toEqual({
    items: [item],
    synthesize: false,
  });
  const align = { clipIds: ['a'], alignOnly: true, detectSilences: true };
  expect(input.parse(align)).toEqual(align);
  for (const bad of [
    { text: ' ' },
    { pitch: 13 },
    { pitch: 1.2 },
    { emotion: '字'.repeat(41) },
    { speed: 0.4 },
    { atSec: -1 },
    { durationSec: 0 },
  ])
    expect(input.safeParse({ items: [{ ...item, ...bad }] }).success).toBe(false);
});
