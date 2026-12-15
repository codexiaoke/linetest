import { expect, it } from 'vitest';
import { LayoutIssueSchema, type Transform } from '@linetest/contracts';
import { evalFrame, inspectFrameLayout, prepareWorkScenes } from '../src/index.js';
import { clip, tall, timelineFor, track, wide, workFor } from './fixtures.js';

const base: Transform = {
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  rotationDegrees: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'contain',
};

it('同轨独立片段重叠、超框和竖屏小字号均给出符合工具契约的问题', async () => {
  const make = (id: string, x: number) =>
    clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ kind: 'terminal_box', id: 'text' + id, lines: ['超长文本'.repeat(50)] }],
        actions: [],
      },
      0,
      60000,
      { aspectOverrides: { '9:16': { x, y: 0.8, width: 0.25, height: 0.08 } } },
    );
  const w = workFor(track('overlay', make('a', 0.5), make('b', 0.55)));
  const p = await prepareWorkScenes(w, timelineFor(w));
  const frame = evalFrame(p, 1, tall);
  const issues = inspectFrameLayout(frame);
  expect(new Set(issues.map((i) => i.kind))).toEqual(
    new Set(['text_truncated', 'overlap', 'outside_safe_area', 'font_too_small']),
  );
  expect(issues.find((i) => i.kind === 'overlap')?.elementIds).toEqual(['texta', 'textb']);
  const issueSchema = LayoutIssueSchema.array();
  expect(issueSchema.safeParse(issues).success).toBe(true);
});

it('同一画面中分栏、铺满背景和透明元素不误报', async () => {
  const s = clip('scene', {
    kind: 'primitive_scene',
    objects: [
      { kind: 'callout_card', id: 'a', title: 'A', body: 'B' },
      { kind: 'terminal_box', id: 'b', lines: ['ok'] },
    ],
    actions: [],
  });
  const take = s.takes[0];
  if (!take) throw Error('缺少合成候选');
  const w = workFor(
    track('main', s),
    track(
      'overlay',
      clip('hidden', take.payload, 0, 240000, { transform: { ...base, x: 2, opacity: 0 } }),
    ),
  );
  const p = await prepareWorkScenes(w, timelineFor(w));
  expect(inspectFrameLayout(evalFrame(p, 1, wide))).toEqual([]);
});

it('主轨和叠加轨的可见前景重叠，报告两个元素', async () => {
  const foreground = (id: string) =>
    clip(id, {
      kind: 'primitive_scene',
      objects: [{ kind: 'terminal_box', id, lines: ['前景'] }],
      actions: [],
    });
  const w = workFor(track('main', foreground('主标题')), track('overlay', foreground('叠加标题')));
  const frame = evalFrame(await prepareWorkScenes(w, timelineFor(w)), 0, wide);
  expect(inspectFrameLayout(frame).filter((i) => i.kind === 'overlap')).toEqual([
    expect.objectContaining({ elementIds: ['主标题', '叠加标题'] }),
  ]);
});

it('同帧连续两处转场各自豁免两端，首尾镜头仍须检查遮挡', async () => {
  const shot = (id: string, start: number) =>
    clip(
      id,
      {
        kind: 'primitive_scene',
        objects: [{ id, kind: 'terminal_box', lines: [id], morphId: '同一元素' }],
        actions: [],
      },
      start,
      60000,
    );
  const w = workFor(track('main', shot('a', 0), shot('b', 10000), shot('c', 15000)));
  w.transitions = [
    { id: 'ab', fromClipId: 'a', toClipId: 'b', kind: 'semantic_morph', durationTicks: 30000 },
    { id: 'bc', fromClipId: 'b', toClipId: 'c', kind: 'fade', durationTicks: 30000 },
  ];
  const frame = evalFrame(await prepareWorkScenes(w, timelineFor(w)), 10, wide);
  const overlaps = inspectFrameLayout(frame).filter((issue) => issue.kind === 'overlap');
  expect(overlaps.map((issue) => issue.elementIds)).toEqual([['a', 'c']]);
});

it('主画轨整幅自定义舞台与镜头推近不误报安全区或底板遮挡', async () => {
  const stage = clip('stage', {
    kind: 'custom_scene',
    path: 'scenes/hero.ts',
    runtime: 'three',
    props: {},
  });
  const card = clip(
    'ov',
    {
      kind: 'primitive_scene',
      objects: [{ id: 'card', kind: 'callout_card', title: '标题', body: '说明' }],
      actions: [],
    },
    0,
    240000,
    { transform: { ...base, x: 0.06, y: 0.08, width: 0.4, height: 0.24 } },
  );
  const sub = clip('sub', { kind: 'narration', text: '3D 舞台叠加前景与字幕', words: [] });
  const stageWork = workFor(track('main', stage), track('overlay', card), track('voice', sub));
  const preparedStage = await prepareWorkScenes(stageWork, timelineFor(stageWork));
  expect(inspectFrameLayout(evalFrame(preparedStage, 30, wide))).toEqual([]);

  const zoomClip = clip(
    'zoom-shot',
    {
      kind: 'primitive_scene',
      objects: [{ id: 'box', kind: 'callout_card', title: '放大测试', body: '内容' }],
      actions: [],
    },
    0,
    240000,
    {
      effects: [
        {
          id: 'z1',
          kind: 'zoom',
          range: { startTick: 0, endTick: 240000 },
          region: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
          scale: 1.3,
        },
      ],
    },
  );
  const zoomWork = workFor(track('main', zoomClip));
  const preparedZoom = await prepareWorkScenes(zoomWork, timelineFor(zoomWork));
  expect(inspectFrameLayout(evalFrame(preparedZoom, 60, wide))).toEqual([]);
});

it('Canvas 2D 自定义画面通过 measureElements 上报真实内容框：消除全幅叠加误报并检出真实字幕重叠', async () => {
  const safeSceneCode = `
    export function renderFrame() {}
    export function measureElements(ctx) {
      return [
        { id: 'tpl_header', box: { x: ctx.width * 0.08, y: ctx.height * 0.08, width: ctx.width * 0.78, height: ctx.height * 0.07 } },
        { id: 'tpl_main', box: { x: ctx.width * 0.08, y: ctx.height * 0.18, width: ctx.width * 0.78, height: ctx.height * 0.50 } },
      ];
    }
  `;
  const overlappingSceneCode = `
    export function renderFrame() {}
    export function measureElements(ctx) {
      return [
        { id: 'tpl_bottom_card', box: { x: ctx.width * 0.08, y: ctx.height * 0.65, width: ctx.width * 0.78, height: ctx.height * 0.15 } },
      ];
    }
  `;
  const tallViewport = { aspectRatio: '9:16' as const, widthPx: 1080, heightPx: 1920 };
  const sub = clip(
    'sub-2line',
    { kind: 'narration', text: '第一行竖屏字幕\n第二行竖屏字幕', words: [] },
    0,
    240000,
  );

  // 1. 叠加轨全幅 custom_scene 上报位于安全区与字幕上沿之上的真实内容框 -> 零误报
  const overlaySafe = clip('ov-tpl', {
    kind: 'custom_scene',
    path: 'scenes/safe.ts',
    runtime: 'canvas2d',
    props: {},
  });
  const safeWork = workFor(track('overlay', overlaySafe), track('voice', sub));
  safeWork.aspectRatio = '9:16';
  safeWork.visualTheme = { ...safeWork.visualTheme, subtitleStyle: 'cinema' };
  const preparedSafe = await prepareWorkScenes(safeWork, timelineFor(safeWork));
  const safeFrame = evalFrame(
    preparedSafe,
    30,
    tallViewport,
    {},
    { 'scenes/safe.ts': safeSceneCode },
  );
  expect(inspectFrameLayout(safeFrame)).toEqual([]);

  // 2. 主轨 custom_scene 上报的内容框实际侵入 9:16 字幕区（65%..80%）-> 精准报出 overlap
  const mainBad = clip('main-tpl', {
    kind: 'custom_scene',
    path: 'scenes/bad.ts',
    runtime: 'canvas2d',
    props: {},
  });
  const badWork = workFor(track('main', mainBad), track('voice', sub));
  badWork.aspectRatio = '9:16';
  badWork.visualTheme = { ...badWork.visualTheme, subtitleStyle: 'cinema' };
  const preparedBad = await prepareWorkScenes(badWork, timelineFor(badWork));
  const badFrame = evalFrame(
    preparedBad,
    30,
    tallViewport,
    {},
    { 'scenes/bad.ts': overlappingSceneCode },
  );
  const overlaps = inspectFrameLayout(badFrame).filter((i) => i.kind === 'overlap');
  expect(overlaps.length).toBe(1);
  expect(overlaps[0]?.elementIds).toEqual(['tpl_bottom_card', 'sub-2line']);
});

it('排版检查遮蔽感知：完全遮蔽不报、部分遮蔽仍报、透明/混合叠加仍报、字幕重叠仍报', async () => {
  const fullOpaqueOverlayCode = `
    export function renderFrame() {}
    export function measureElements(ctx) {
      return [
        { id: 'tpl_backdrop', box: { x: 0, y: 0, width: ctx.width, height: ctx.height }, opaqueBackdrop: true },
        { id: 'principle_header', box: { x: ctx.width * 0.08, y: ctx.height * 0.08, width: ctx.width * 0.78, height: ctx.height * 0.07 } },
        { id: 'principle_main', box: { x: ctx.width * 0.08, y: ctx.height * 0.18, width: ctx.width * 0.78, height: ctx.height * 0.45 } },
      ];
    }
  `;
  const halfOpaqueOverlayCode = `
    export function renderFrame() {}
    export function measureElements(ctx) {
      return [
        { id: 'tpl_backdrop', box: { x: 0, y: 0, width: ctx.width * 0.5, height: ctx.height }, opaqueBackdrop: true },
        { id: 'principle_main', box: { x: ctx.width * 0.08, y: ctx.height * 0.18, width: ctx.width * 0.78, height: ctx.height * 0.45 } },
      ];
    }
  `;
  const transparentOverlayCode = `
    export function renderFrame() {}
    export function measureElements(ctx) {
      return [
        { id: 'principle_header', box: { x: ctx.width * 0.08, y: ctx.height * 0.08, width: ctx.width * 0.78, height: ctx.height * 0.07 } },
        { id: 'principle_main', box: { x: ctx.width * 0.08, y: ctx.height * 0.18, width: ctx.width * 0.78, height: ctx.height * 0.45 } },
      ];
    }
  `;
  const overlappingSubtitleCode = `
    export function renderFrame() {}
    export function measureElements(ctx) {
      return [
        { id: 'tpl_backdrop', box: { x: 0, y: 0, width: ctx.width, height: ctx.height }, opaqueBackdrop: true },
        { id: 'principle_main', box: { x: ctx.width * 0.08, y: ctx.height * 0.18, width: ctx.width * 0.78, height: ctx.height * 0.68 } },
      ];
    }
  `;

  const mainPrimitive = clip('main-prim', {
    kind: 'primitive_scene',
    objects: [
      { id: 'subject', kind: 'callout_card', title: '底层卡片', body: '被全屏原理模板盖住' },
    ],
    actions: [],
  });
  const tallViewport = { aspectRatio: '9:16' as const, widthPx: 1080, heightPx: 1920 };
  const sub = clip(
    'sub-line',
    { kind: 'narration', text: '竖屏底部正常字幕', words: [] },
    0,
    240000,
  );

  // 1. 完全遮蔽不报（全幅不透明叠加轨完全盖住主画轨 subject，包括下层越出安全区也不再误报）
  const mainOutOfSafe = clip(
    'main-out',
    {
      kind: 'primitive_scene',
      objects: [
        {
          id: 'subject',
          kind: 'callout_card',
          title: '底层越界卡片',
          body: '仍被全幅底板完全遮蔽',
        },
      ],
      actions: [],
    },
    0,
    240000,
    { transform: { ...base, x: 0.01, y: 0.01, width: 0.98, height: 0.98 } },
  );
  const fullOverlay = clip('ov-full', {
    kind: 'custom_scene',
    path: 'scenes/full.ts',
    runtime: 'canvas2d',
    props: {},
  });
  const wFull = workFor(
    track('main', mainOutOfSafe),
    track('overlay', fullOverlay),
    track('voice', sub),
  );
  wFull.aspectRatio = '9:16';
  const fFull = evalFrame(
    await prepareWorkScenes(wFull, timelineFor(wFull)),
    30,
    tallViewport,
    {},
    { 'scenes/full.ts': fullOpaqueOverlayCode },
  );
  expect(inspectFrameLayout(fFull)).toEqual([]);

  // 2. 部分遮蔽仍报（仅左半屏不透明底板，右侧未被完全盖住的 subject 仍与 principle_main 报 overlap）
  const halfOverlay = clip('ov-half', {
    kind: 'custom_scene',
    path: 'scenes/half.ts',
    runtime: 'canvas2d',
    props: {},
  });
  const wHalf = workFor(track('main', mainPrimitive), track('overlay', halfOverlay));
  wHalf.aspectRatio = '9:16';
  const fHalf = evalFrame(
    await prepareWorkScenes(wHalf, timelineFor(wHalf)),
    30,
    tallViewport,
    {},
    { 'scenes/half.ts': halfOpaqueOverlayCode },
  );
  expect(
    inspectFrameLayout(fHalf)
      .filter((i) => i.kind === 'overlap')
      .map((i) => i.elementIds),
  ).toEqual([['subject', 'principle_main']]);

  // 3a. 半透明叠加层（opacity < 1）即使声明 opaqueBackdrop 也不构成完全遮蔽，仍报 overlap
  const semiOverlay = clip(
    'ov-semi',
    { kind: 'custom_scene', path: 'scenes/full.ts', runtime: 'canvas2d', props: {} },
    0,
    240000,
    { transform: { ...base, opacity: 0.85 } },
  );
  const wSemi = workFor(track('main', mainPrimitive), track('overlay', semiOverlay));
  wSemi.aspectRatio = '9:16';
  const fSemi = evalFrame(
    await prepareWorkScenes(wSemi, timelineFor(wSemi)),
    30,
    tallViewport,
    {},
    { 'scenes/full.ts': fullOpaqueOverlayCode },
  );
  expect(
    inspectFrameLayout(fSemi)
      .filter((i) => i.kind === 'overlap')
      .map((i) => i.elementIds),
  ).toContainEqual(['subject', 'principle_main']);

  // 3b. 非 normal 混合模式或未声明 opaqueBackdrop 的透明叠加层仍报 overlap
  const blendOverlay = clip(
    'ov-blend',
    { kind: 'custom_scene', path: 'scenes/full.ts', runtime: 'canvas2d', props: {} },
    0,
    240000,
    { transform: { ...base, blendMode: 'screen' } },
  );
  const wBlend = workFor(track('main', mainPrimitive), track('overlay', blendOverlay));
  wBlend.aspectRatio = '9:16';
  const fBlend = evalFrame(
    await prepareWorkScenes(wBlend, timelineFor(wBlend)),
    30,
    tallViewport,
    {},
    { 'scenes/full.ts': fullOpaqueOverlayCode },
  );
  expect(
    inspectFrameLayout(fBlend)
      .filter((i) => i.kind === 'overlap')
      .map((i) => i.elementIds),
  ).toContainEqual(['subject', 'principle_main']);

  const plainOverlay = clip('ov-plain', {
    kind: 'custom_scene',
    path: 'scenes/plain.ts',
    runtime: 'canvas2d',
    props: {},
  });
  const wPlain = workFor(track('main', mainPrimitive), track('overlay', plainOverlay));
  wPlain.aspectRatio = '9:16';
  const fPlain = evalFrame(
    await prepareWorkScenes(wPlain, timelineFor(wPlain)),
    30,
    tallViewport,
    {},
    { 'scenes/plain.ts': transparentOverlayCode },
  );
  expect(
    inspectFrameLayout(fPlain)
      .filter((i) => i.kind === 'overlap')
      .map((i) => i.elementIds),
  ).toContainEqual(['subject', 'principle_main']);

  // 4. 字幕永远位于最上层：即使叠加轨有全幅 opaqueBackdrop，主体侵入字幕区仍照常报 overlap
  const subOverlapOverlay = clip('ov-sub-hit', {
    kind: 'custom_scene',
    path: 'scenes/subhit.ts',
    runtime: 'canvas2d',
    props: {},
  });
  const wSubHit = workFor(
    track('main', mainPrimitive),
    track('overlay', subOverlapOverlay),
    track('voice', sub),
  );
  wSubHit.aspectRatio = '9:16';
  const fSubHit = evalFrame(
    await prepareWorkScenes(wSubHit, timelineFor(wSubHit)),
    30,
    tallViewport,
    {},
    { 'scenes/subhit.ts': overlappingSubtitleCode },
  );
  const subOverlaps = inspectFrameLayout(fSubHit)
    .filter((i) => i.kind === 'overlap')
    .map((i) => i.elementIds);
  expect(subOverlaps).toEqual([['principle_main', 'sub-line']]);
});

it('构图只计算可见交集，同一包装对多层视频的遮挡按类别去重', async () => {
  const take = (id: string) => clip(id, { kind: 'media', assetId: 'video', stream: 'visual' });
  const scene = (id: string) =>
    clip(id, { kind: 'custom_scene', path: `scenes/${id}.ts`, runtime: 'canvas2d', props: {} });
  const raw = take('raw');
  const middle = scene('cover');
  const label = scene('label');
  const foreground = take('front');
  const region = { x: 0.45, y: 0.15, width: 0.1, height: 0.12, confidence: 0.9 };
  const shot = { faces: [region], faceCount: 1, subjects: [], text: [], emptyArea: null };
  const sources = {
    'scenes/cover.ts': `
      export function renderFrame() {}
      export function measureElements(ctx) {
        return [{id:"plate",box:{x:0,y:0,width:ctx.width*0.5,height:ctx.height},opaqueBackdrop:true}];
      }`,
    'scenes/label.ts': `
      export function renderFrame() {}
      export function measureElements(ctx) {
        return [{id:"note",box:{x:ctx.width*0.4,y:ctx.height*0.15,width:ctx.width*0.1,height:ctx.height*0.12}}];
      }`,
  };
  const inspect = async (layers: (typeof label)[], includeFront = false) => {
    const work = workFor(track('main', raw), track('overlay', ...layers));
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    const frame = evalFrame(prepared, 15, wide, {}, sources);
    const shots = new Map([['raw', shot]]);
    if (includeFront) shots.set('front', shot);
    const hits: number[] = [];
    const issues = inspectFrameLayout(frame, {
      clips: new Map(prepared.clips.map((c) => [c.id, c])),
      shots,
      compositionOnly: true,
      measure(id, sample) {
        if (id === 'label') hits.push(sample.targets.length);
      },
    });
    issues.forEach((i) => LayoutIssueSchema.parse(i));
    return { hits, messages: issues.map((i) => i.message) };
  };
  // 脸跨越画面中线，左半张脸与卡片的交集恰好完全藏在中间底板后。
  expect(await inspect([middle, label])).toEqual({ hits: [0], messages: [] });
  const messages = ['「label」挡住了画面里的人脸（F15）'];
  const translucent = { ...base, opacity: 0.5 };
  expect(await inspect([{ ...middle, transform: translucent }, label])).toEqual({
    hits: [1],
    messages,
  });
  expect(await inspect([foreground, label])).toEqual({ hits: [], messages: [] });
  expect(await inspect([foreground, label], true)).toEqual({ hits: [1], messages });
  expect(await inspect([{ ...foreground, transform: translucent }, label], true)).toEqual({
    hits: [2],
    messages,
  });
  expect(await inspect([label, foreground], true)).toEqual({ hits: [], messages: [] });
});
