import { describe, expect, it } from 'vitest';
import {
  AnchorSpecSchema,
  AssetRecordSchema,
  ClipPayloadSchema,
  ClipSchema,
  EffectSpecSchema,
  FPS_PRESETS,
  FrameIndexSchema,
  NarrationPayloadSchema,
  PrimitiveObjectSchema,
  PrimitiveSceneSchema,
  ProjectedWorkSchema,
  ProvenanceSpecSchema,
  RationalFpsSchema,
  StagingScenePathSchema,
  TICKS_PER_SECOND,
  TickRangeSchema,
  TickSchema,
  TrackKindSchema,
  TransitionSpecSchema,
  WorkAnnotationSchema,
  WorkDocumentSchema,
} from '../src/index.js';
import { asset, clip, narration, staged, work } from './fixtures.js';

describe('时间和轨道语义', () => {
  it('所有预设都保留精确整数，允许锚点提前', () => {
    expect(TICKS_PER_SECOND).toBe(60000);
    expect(FPS_PRESETS.map((fps) => RationalFpsSchema.parse(fps))).toContainEqual({
      numerator: 24000,
      denominator: 1001,
    });
    expect(
      AnchorSpecSchema.parse({ targetClipId: 'intro', cueId: 'verb', offsetTicks: -10 })
        .offsetTicks,
    ).toBe(-10);
    for (const kind of ['main', 'overlay', 'cue', 'voice', 'audio'])
      expect(TrackKindSchema.parse(kind)).toBe(kind);
    expect(TrackKindSchema.safeParse('video').success).toBe(false);
  });
  it.each([0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('拒绝不安全的 Tick %s', (v) =>
    expect(TickSchema.safeParse(v).success).toBe(false),
  );
  it('拒绝负帧、零分母和空区间', () => {
    expect(FrameIndexSchema.safeParse(-1).success).toBe(false);
    expect(RationalFpsSchema.safeParse({ numerator: 30, denominator: 0 }).success).toBe(false);
    expect(TickRangeSchema.safeParse({ startTick: 5, endTick: 5 }).success).toBe(false);
  });
});
describe('作品候选与原语', () => {
  it.each([
    { kind: 'media', assetId: 'image', playback: { mode: 'freeze', sourceFrame: 3 } },
    { kind: 'primitive_scene', objects: [], actions: [] },
    staged,
    { ...staged, path: 'scenes/课程/镜头.take-b.tsx' },
    narration,
  ])('解析 $kind 候选', (payload) =>
    expect(ClipPayloadSchema.parse(payload).kind).toBe(payload.kind),
  );
  it.each([
    'scenes/../demo.ts',
    'scenes/.staging/../../demo.ts',
    '/scenes/demo.ts',
    'scenes//A.ts',
    'scenes/a\\b.ts',
    'scenes/.staging/.hidden/x.ts',
    'scenes/%2e%2e/a.ts',
    'scenes/CON.ts',
    'scenes/demo.js',
  ])('拒绝路径 %s', (path) => {
    expect(ClipPayloadSchema.safeParse({ ...staged, path }).success).toBe(false);
  });
  it('正式与暂存路径分开，已保存清单的所有备选都须转正', () => {
    expect(StagingScenePathSchema.safeParse('scenes/正式.tsx').success).toBe(false);
    const candidate = {
      ...work,
      tracks: [
        {
          id: 'v',
          title: '',
          kind: 'main',
          clips: [{ ...clip, takes: [...clip.takes, { id: 'b', label: '待审', payload: staged }] }],
        },
      ],
    };
    expect(ProjectedWorkSchema.safeParse(candidate).success).toBe(true);
    expect(WorkDocumentSchema.safeParse(candidate).success).toBe(false);
  });
  it('七类原语及词锚点动作可以联合编排', () => {
    const objects = [
      { kind: 'code_stepper', id: 'code', language: 'ts', steps: ['let x = 1'] },
      { kind: 'terminal_box', id: 'terminal', lines: ['1'] },
      { kind: 'diagram_graph', id: 'flow', nodes: [{ id: 'n', label: '节点' }], edges: [] },
      { kind: 'matrix_grid', id: 'matrix', cells: [[1, '2']] },
      { kind: 'queue_track', id: 'cache', items: [] },
      { kind: 'callout_card', id: 'card', title: '原因', body: '命中缓存' },
      { kind: 'math_formula', id: 'math', latex: 'x^2' },
    ];
    const action = {
      id: 'highlight',
      kind: 'highlight',
      targetId: 'code',
      durationTicks: 200,
      timing: { anchor: { targetClipId: 'intro', cueId: 'verb', offsetTicks: 0 } },
    };
    expect(
      PrimitiveSceneSchema.parse({ kind: 'primitive_scene', objects, actions: [action] }).objects,
    ).toHaveLength(7);
    expect(
      PrimitiveSceneSchema.safeParse({
        kind: 'primitive_scene',
        objects,
        actions: [{ ...action, targetId: 'missing' }],
      }).success,
    ).toBe(false);
    expect(ClipPayloadSchema.safeParse({ kind: 'unknown' }).success).toBe(false);
  });
  it('拒绝丢失的采用指针、候选 ID 冲突和重叠词锚点', () => {
    expect(ClipSchema.safeParse({ ...clip, activeTakeId: 'absent' }).success).toBe(false);
    expect(ClipSchema.safeParse({ ...clip, takes: [...clip.takes, ...clip.takes] }).success).toBe(
      false,
    );
    expect(
      ClipPayloadSchema.safeParse({
        ...narration,
        words: [...narration.words, { id: 'next', text: '后', startTick: 1, endTick: 2 }],
      }).success,
    ).toBe(false);
  });
  it('扩展包原语可随场景落盘，参数缺省为空且拒绝函数', () => {
    const widget = { kind: 'pack_widget', id: 'globe', packId: 'science', widgetId: 'globe' };
    expect(PrimitiveObjectSchema.parse(widget)).toEqual({ ...widget, params: {} });
    const object = { ...widget, params: { rings: [1, 2], style: { glow: true } } };
    const scene = { kind: 'primitive_scene', objects: [object], actions: [] };
    expect(ClipPayloadSchema.parse(JSON.parse(JSON.stringify(scene)))).toEqual(scene);
    expect(PrimitiveObjectSchema.safeParse({ ...widget, packId: ' ' }).success).toBe(false);
    expect(
      PrimitiveObjectSchema.safeParse({ ...widget, params: { compute: () => 1 } }).success,
    ).toBe(false);
  });
});
describe('版本一作品清单', () => {
  it('往返作品 JSON 并保留旁白的素材指纹引用', () => {
    const legacy = WorkDocumentSchema.parse(JSON.parse(JSON.stringify(work)));
    expect(legacy).toEqual(work);
    expect(legacy).not.toHaveProperty('silentReadingCpm');
    expect(legacy.visualTheme).not.toHaveProperty('subtitleHighlightColor');
    expect(legacy.tracks[0]?.clips[0]).not.toHaveProperty('reviewFlag');
    expect(NarrationPayloadSchema.parse(narration)).toEqual(narration);
    expect(WorkDocumentSchema.safeParse({ ...work, assets: [] }).success).toBe(false);
    expect(
      WorkDocumentSchema.safeParse({ ...work, assets: [asset, { ...asset, id: 'again' }] }).success,
    ).toBe(false);
    expect(WorkDocumentSchema.safeParse({ ...work, uiTheme: 'light' }).success).toBe(false);
    expect(WorkDocumentSchema.safeParse({ ...work, schemaVersion: 2 }).success).toBe(false);
  });
  it('影院双语字幕与静音阅读语速按可选字段持久化', () => {
    const payload = {
      ...narration,
      text: '**入队**',
      secondaryText: 'Enqueue',
      highlights: ['入队'],
    };
    const input = {
      ...work,
      silentReadingCpm: 220,
      visualTheme: {
        ...work.visualTheme,
        subtitleStyle: 'cinema',
        subtitleHighlightColor: '#ffc100',
      },
      tracks: [
        {
          id: 'voice',
          title: '旁白',
          kind: 'voice',
          clips: [{ ...clip, takes: [{ id: 'a', label: '双语', payload }] }],
        },
      ],
    };
    expect(WorkDocumentSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(NarrationPayloadSchema.safeParse({ ...payload, highlights: [''] }).success).toBe(false);
    expect(WorkDocumentSchema.safeParse({ ...input, silentReadingCpm: 601 }).success).toBe(false);
  });
  it('保存源指纹、待核对状态和失去挂靠的动作', () => {
    const provenance = {
      id: 'code',
      source: { kind: 'code', file: 'cache.ts', startLine: 1, endLine: 2 },
      licenseStatus: 'owned',
      contentSha256: 'd'.repeat(64),
    };
    const reviewFlag = {
      status: 'needs_review',
      reason: '源码发生变更',
      provenanceIds: ['code'],
      markedAt: '2026-12-08T06:00:00.000Z',
      unanchoredActionIds: ['explain-cache'],
    };
    const input = { ...clip, provenance: [provenance], reviewFlag };
    expect(ClipSchema.parse(JSON.parse(JSON.stringify(input)))).toEqual(input);
    expect(
      ProvenanceSpecSchema.safeParse({ ...provenance, contentSha256: 'A'.repeat(64) }).success,
    ).toBe(false);
    expect(
      ClipSchema.safeParse({ ...input, reviewFlag: { ...reviewFlag, status: 'ignored' } }).success,
    ).toBe(false);
  });
  it('素材可外部引用，作品内归档路径不能逃逸', () => {
    expect(
      AssetRecordSchema.safeParse({
        ...asset,
        location: { kind: 'external', path: '/demo/audio.wav' },
      }).success,
    ).toBe(true);
    expect(
      AssetRecordSchema.safeParse({
        ...asset,
        location: { kind: 'archived', path: 'assets/../external.wav' },
      }).success,
    ).toBe(false);
    expect(AssetRecordSchema.safeParse({ ...asset, sha256: 'truncated' }).success).toBe(false);
  });
  it('校验画幅独立覆盖、出处、特效范围、转场和创作者批注', () => {
    expect(
      ClipSchema.parse({ ...clip, aspectOverrides: { '9:16': { fit: 'cover' } } }).aspectOverrides[
        '9:16'
      ]?.fit,
    ).toBe('cover');
    expect(
      ProvenanceSpecSchema.safeParse({
        id: 'src',
        licenseStatus: 'licensed',
        source: { kind: 'code', file: 'a.ts', startLine: 4, endLine: 2 },
      }).success,
    ).toBe(false);
    expect(
      EffectSpecSchema.safeParse({
        kind: 'gain',
        id: 'g',
        range: { startTick: 0, endTick: 20 },
        gainDb: -4,
      }).success,
    ).toBe(true);
    expect(
      TransitionSpecSchema.safeParse({
        id: 'cut',
        kind: 'wipe',
        fromClipId: 'a',
        toClipId: 'a',
        durationTicks: 4,
      }).success,
    ).toBe(false);
    expect(
      WorkAnnotationSchema.parse({ id: 'fix', atTick: 360, text: '核对画面', status: 'open' })
        .atTick,
    ).toBe(360);
  });
});

it('每次解析均获得独立的默认元素锁', () => {
  const first = ClipSchema.parse({ ...clip, locks: undefined });
  first.locks.elementIds.push('code');
  expect(ClipSchema.parse({ ...clip, locks: undefined }).locks.elementIds).toEqual([]);
});

it('带空格、括号和中文标点的源文件名可随作品归档', () => {
  expect(
    AssetRecordSchema.safeParse({
      ...asset,
      location: { kind: 'archived', path: 'assets/截图（步骤 2）.png' },
    }).success,
  ).toBe(true);
});

it('有理数帧率至多每 Tick 一帧，未约分的比值也按实际帧率校验', () => {
  for (const denominator of [1, 2, 150_119_987_579]) {
    const numerator = TICKS_PER_SECOND * denominator;
    expect(RationalFpsSchema.safeParse({ numerator, denominator }).success).toBe(true);
    expect(RationalFpsSchema.safeParse({ numerator: numerator + 1, denominator }).success).toBe(
      false,
    );
  }
});

it('作品只接受同轨不同片段之间的转场', () => {
  const track = { id: 'main', kind: 'main', title: '', clips: [clip] };
  const next = { ...clip, id: 'next' };
  const transition = {
    id: 'cut',
    kind: 'cut',
    durationTicks: 0,
    fromClipId: clip.id,
    toClipId: next.id,
  };
  const input = { ...work, tracks: [{ ...track, clips: [clip, next] }], transitions: [transition] };
  expect(ProjectedWorkSchema.safeParse(input).success).toBe(true);
  expect(
    ProjectedWorkSchema.safeParse({
      ...input,
      tracks: [track, { ...track, id: 'overlay', clips: [next] }],
    }).success,
  ).toBe(false);
  expect(
    ProjectedWorkSchema.safeParse({
      ...input,
      transitions: [{ ...transition, toClipId: clip.id }],
    }).success,
  ).toBe(false);
});
