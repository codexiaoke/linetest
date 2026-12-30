import { describe, expect, it, vi } from 'vitest';
import {
  evalFrame,
  prepareWorkScenes,
  renderFrameToHtml,
  freehandOutline,
  interpolateClosedPath,
  sampleEase,
  sampleSpring,
  hashStableSeed,
  inspectFrameLayout,
} from '../src/index.js';
import {
  compositeWork,
  wide,
  tall,
  timelineFor,
  clip,
  workFor,
  track,
  action,
} from './fixtures.js';

const clicks = {
  first: [
    { tick: 0, x: 0.2, y: 0.8 },
    { tick: 88000, x: 0.4, y: 0.2 },
    { tick: 110000, x: 0.9, y: 0.8 },
  ],
};
function assertPreparedScene(prepared: Awaited<ReturnType<typeof prepareWorkScenes>>) {
  const scene = prepared.clips.find((c) => c.id === 'first');
  if (scene?.payload.kind !== 'primitive_scene') throw Error('缺少主镜头');
  const code = scene.payload.objects.find((o) => o.kind === 'code_stepper');
  const graph = scene.payload.objects.find((o) => o.kind === 'diagram_graph');
  expect(code?.keyedSteps[1]?.pairs.length).toBeGreaterThan(0);
  expect(graph?.graph.edges[0]?.points.length).toBeGreaterThan(1);
  expect(scene.effects[1]?.paths[0]).toMatch(/^M/);
}

function assertEvaluatedFrame48(frame: ReturnType<typeof evalFrame>) {
  expect(frame.layers.map((l) => l.clipId)).toEqual(['first', 'voice']);
  const [from, voice] = frame.layers;
  if (!from || !voice) throw Error('缺少预期图层');
  const byId = new Map(from.elements.map((e) => [e.id, e]));
  const codeEl = byId.get('code');
  expect(codeEl?.morph).toBeUndefined();
  expect(
    codeEl?.parts.some((part) => part.kind === 'text' && part.opacity > 0 && part.opacity < 1),
  ).toBe(true);
  expect(byId.get('terminal')?.parts).toContainEqual(
    expect.objectContaining({ text: 'ready', opacity: 1 }),
  );
  expect(byId.get('card')?.parts).toContainEqual(expect.objectContaining({ text: '10' }));
  expect(byId.get('queue')?.parts).toContainEqual(expect.objectContaining({ text: '乙' }));
  expect(new Set(from.elements.flatMap((e) => e.actions.map((a) => a.kind))).size).toBe(8);
  expect(from.effects.map((e) => e.kind)).toEqual(['zoom', 'annotation', 'cursor']);
  expect(voice.elements[0]?.parts).toContainEqual(
    expect.objectContaining({ text: '入队，继续。', ink: 'foreground' }),
  );
  expect(renderFrameToHtml(frame)).toContain('，');
}

describe('公共成片入口', () => {
  it('两次抽取第 48 帧以及 JSON 缓存回放得到完全相同的结构与 HTML', async () => {
    const w = compositeWork(),
      timeline = timelineFor(w);
    const prepared = await prepareWorkScenes(w, timeline);
    const saved = JSON.stringify(prepared);
    const frames = [48, 0, 72, 12, 48].map((i) => evalFrame(prepared, i, wide, clicks));
    const html = frames.map((f) => renderFrameToHtml(f));
    expect(frames[0]).toStrictEqual(frames[4]);
    expect(html[0]).toBe(html[4]);
    expect(new Set(html).size).toBe(4);
    expect(JSON.stringify(prepared)).toBe(saved);
    expect(html[0]).toContain('data-element-id="formula"');
    expect(html[0]).toContain('katex-html');
    expect(html[0]).not.toContain('data-clip-id="next"');
    expect(html[2]).toContain('data-clip-id="next"');
    expect(html[0]).not.toContain('--ui-');
    const cache = JSON.parse(saved);
    const restored = await prepareWorkScenes(w, timeline, { cache });
    expect(restored).toBe(cache);
    expect(Object.isFrozen(restored.clips[0]?.timing.range)).toBe(true);
    expect(renderFrameToHtml(evalFrame(restored, 48, wide, clicks))).toBe(html[0]);
    w.visualTheme.foreground = '#ffaabb';
    const changed = await prepareWorkScenes(w, timeline, { cache });
    expect(changed.cacheKey).not.toBe(restored.cacheKey);
    expect(html[0]).not.toContain('#ffaabb');
    expect(renderFrameToHtml(evalFrame(changed, 48, wide, clicks))).toContain('#ffaabb');
  });

  it('固化配对、节点与标注；动作、旁白及两个转场对象均进入实际画面', async () => {
    const w = compositeWork();
    const p = await prepareWorkScenes(w, timelineFor(w));
    assertPreparedScene(p);
    assertEvaluatedFrame48(evalFrame(p, 48, wide, clicks));
    const frame = evalFrame(p, 72, wide, clicks);
    expect(frame.layers.map((l) => l.clipId)).toEqual(['first', 'next', 'voice']);
    const [from, to] = frame.layers;
    const codeEl = from?.elements.find((e) => e.id === 'code');
    expect(codeEl?.morph?.stageBox).toEqual(to?.elements[0]?.morph?.stageBox);
    expect(codeEl?.morph?.stageBox.width).toBeGreaterThan(0);
    const before = evalFrame(p, 9, wide);
    const matrixActions = before.layers[0]?.elements
      .find((e) => e.id === 'matrix')
      ?.actions.map((a) => a.kind);
    expect(matrixActions).not.toContain('highlight');
    const overlaps = inspectFrameLayout(frame)
      .filter((i) => i.kind === 'overlap')
      .map((i) => i.elementIds);
    expect(overlaps).toContainEqual(['code', 'graph']);
    expect(overlaps).not.toContainEqual(['code', 'continuation']);
  });
  it('竖版重排，局部变换继承基础值，同一快照可切回横版', async () => {
    const w = compositeWork(),
      p = await prepareWorkScenes(w, timelineFor(w));
    const a = evalFrame(p, 0, wide),
      b = evalFrame(p, 0, tall);
    expect(b.layers[0]?.box).toEqual({ x: 0, y: 76.8, width: 864, height: 1920 });
    const [left, right] = a.layers[0]?.elements ?? [],
      [top, bottom] = b.layers[0]?.elements ?? [];
    expect(left?.box.y).toBe(right?.box.y);
    expect(top?.box.x).toBe(bottom?.box.x);
    expect(top?.box.y).toBeLessThan(bottom?.box.y ?? 0);
    expect(evalFrame(p, 0, wide)).toStrictEqual(a);
  });
  it('使用解析区间、词锚点和半开帧；分数帧率边界同时触发动作与特效', async () => {
    const a = action('x', 'count', { from: 3, to: 9 });
    a.durationTicks = 0;
    a.timing = { anchor: { targetClipId: 'v', cueId: 'key', offsetTicks: 0 } };
    const v = clip('v', { kind: 'narration', words: [], text: '时间' }, 0, 60000, {
      cues: [{ id: 'key', atTick: 3, label: '点' }],
    });
    const main = clip(
      'c',
      {
        kind: 'primitive_scene',
        objects: [{ kind: 'terminal_box', id: 'x', lines: ['ok'] }],
        actions: [a],
      },
      0,
      120000,
      {
        effects: [
          {
            kind: 'focus',
            id: 'focus',
            anchor: { targetClipId: 'v', cueId: 'key', offsetTicks: 0 },
            range: { startTick: 0, endTick: 1 },
            region: { x: 0, y: 0, width: 0.2, height: 0.5 },
            dim: 0.4,
          },
        ],
      },
    );
    const w = workFor(track('main', main), track('cue', v));
    w.fps = { numerator: 24000, denominator: 1001 };
    const tl = timelineFor(w);
    const timing = tl.clips.find((c) => c.clipId === 'v');
    if (!timing) throw Error('缺少时间');
    timing.range = { startTick: 2500, endTick: 62500 };
    timing.startFrame = 1;
    timing.endFrame = 25;
    const p = await prepareWorkScenes(w, tl);
    expect(evalFrame(p, 0, wide).layers[0]?.elements[0]?.actions).toEqual([]);
    const first = evalFrame(p, 1, wide);
    expect(first.tick).toBe(2503);
    expect(first.layers[0]?.elements[0]?.actions[0]?.progress).toBe(1);
    expect(first.layers[0]?.effects[0]?.kind).toBe('focus');
    expect(evalFrame(p, 2, wide).layers[0]?.effects).toEqual([]);
    expect(evalFrame(p, 25, wide).layers.map((l) => l.clipId)).not.toContain('v');
  });
  it('数学采样与自由笔迹可跳时复算', () => {
    expect(hashStableSeed('圈')).toBeGreaterThan(0);
    expect(sampleEase('snappy', 0.5)).toBeGreaterThan(0.5);
    const at = sampleSpring(210);
    sampleSpring(1);
    expect(sampleSpring(210)).toBe(at);
    const interp = interpolateClosedPath('M0 0L2 0L0 2Z', 'M0 0L6 0L0 6Z');
    expect(interp(0.5)).toContain('4');
    expect(
      freehandOutline([
        { x: 1, y: 1 },
        { x: 8, y: 4 },
      ]),
    ).toMatch(/^M.*Z$/);
  });
});

it('圈、线与引出线按相同种子独立重建，焦点和隐私按数组顺序合成', async () => {
  const w = compositeWork();
  const c = w.tracks.find((t) => t.kind === 'main')?.clips[0];
  if (!c) throw Error('缺少镜头');
  const region = { x: 0.1, y: 0.1, width: 0.65, height: 0.5 },
    range = { startTick: 0, endTick: 60000 };
  c.effects = [
    ...(['circle', 'underline', 'leader'] as const).map((shape) => ({
      id: shape,
      kind: 'annotation' as const,
      shape,
      region,
      range,
    })),
    { id: 'focus', kind: 'focus', region, range, dim: 0.6 },
    { id: 'blur', kind: 'privacy', mode: 'blur', region, range },
    { id: 'solid', kind: 'privacy', mode: 'mask', region, range },
  ];
  const timeline = timelineFor(w);
  const p = await prepareWorkScenes(w, timeline),
    q = await prepareWorkScenes(w, timeline);
  const frame = evalFrame(p, 10, wide);
  expect(JSON.stringify(q)).toBe(JSON.stringify(p));
  expect(frame.layers[0]?.effects.map((e) => e.kind)).toEqual([
    'annotation',
    'annotation',
    'annotation',
    'focus',
    'privacy',
    'privacy',
  ]);
  const html = renderFrameToHtml(frame);
  expect(html).toContain('brightness(0)');
  expect(html).toContain('feGaussianBlur');
  const paths = frame.layers[0]?.effects.flatMap((e) => (e.kind === 'annotation' ? e.paths : []));
  expect(new Set(paths).size).toBe(3);
  expect(evalFrame(p, 30, wide).layers[0]?.effects).toEqual([]);
});

it('投影中的代码与公式不能越过成片主题，文字与语义 ID 均正确转义', async () => {
  const w = workFor(
    track(
      'main',
      clip('特写"', {
        kind: 'primitive_scene',
        objects: [
          { id: 't&1', kind: 'terminal_box', lines: ['<示例> & "注释"'] },
          { id: 'f', kind: 'math_formula', latex: '\\fcolorbox{red}{blue}{A}' },
        ],
        actions: [],
      }),
    ),
  );
  const p = await prepareWorkScenes(w, timelineFor(w));
  const html = renderFrameToHtml(evalFrame(p, 0, wide));
  expect(html).toContain('data-clip-id="特写&quot;"');
  expect(html).toContain('data-element-id="t&amp;1"');
  expect(html).toContain('&lt;示例&gt; &amp; &quot;注释&quot;');
  expect(html).not.toMatch(/color:(?:red|blue)/);
  expect(html).toContain('border-color:' + w.visualTheme.accent);
});

it('矩阵内单格文字超框也报告截断', async () => {
  const w = workFor(
    track(
      'main',
      clip('m', {
        kind: 'primitive_scene',
        objects: [
          { id: 'cells', kind: 'matrix_grid', cells: [['超长单元格'.repeat(7), '2', '3', '4']] },
        ],
        actions: [],
      }),
    ),
  );
  const p = await prepareWorkScenes(w, timelineFor(w));
  expect(inspectFrameLayout(evalFrame(p, 0, wide))).toEqual([
    expect.objectContaining({ kind: 'text_truncated', elementIds: ['cells'] }),
  ]);
});

it('代码步进冷准备无需读取配对挂钟，重复标识符和跨行移动的配对唯一且稳定', async () => {
  const original = 'let alpha = beta;\nlet gamma = beta;';
  const moved = 'let gamma = beta;\nconst extra = 4;\nlet alpha = beta;';
  const w = workFor(
    track(
      'main',
      clip('code', {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'code_stepper',
            id: 'ts',
            language: 'typescript',
            steps: [original, moved, original],
          },
        ],
        actions: [],
      }),
    ),
  );
  const timeline = timelineFor(w);
  const first = await prepareWorkScenes(w, timeline);
  let time = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (time += 2000));
  let second;
  try {
    second = await prepareWorkScenes(w, timeline);
  } finally {
    clock.mockRestore();
  }
  expect(second).toStrictEqual(first);
  for (const version of [1, 2, 3, 4]) {
    const legacy = JSON.parse(JSON.stringify({ ...first, version, clips: [] }));
    expect(await prepareWorkScenes(w, timeline, { cache: legacy })).toStrictEqual(first);
  }
  expect(renderFrameToHtml(evalFrame(second, 14, wide))).toBe(
    renderFrameToHtml(evalFrame(first, 14, wide)),
  );
  const scene = first.clips[0]?.payload;
  const code = scene?.kind === 'primitive_scene' && scene.objects[0];
  if (!code || code.kind !== 'code_stepper') throw Error('缺少代码');
  for (const [index, step] of code.keyedSteps.entries()) {
    expect(new Set(step.tokens.map((token) => token.key)).size).toBe(step.tokens.length);
    if (!index) continue;
    const previous = code.keyedSteps[index - 1];
    const texts = step.pairs.map(({ from, to }) => {
      const token = step.tokens[to];
      expect(token?.key).toBe(previous?.tokens[from]?.key);
      return token?.text;
    });
    expect(texts).toEqual(expect.arrayContaining(['alpha', 'gamma']));
    expect(texts.filter((text) => text?.includes('beta'))).toHaveLength(2);
  }
});

it('纯文本代码步进无需语法分词，配对阶段不读取挂钟', async () => {
  const w = workFor(
    track(
      'main',
      clip('code', {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'code_stepper',
            id: 'plain',
            language: 'text',
            steps: ['first\nsecond', 'second\nfirst'],
          },
        ],
        actions: [],
      }),
    ),
  );
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
    throw Error('配对读取挂钟');
  });
  try {
    await prepareWorkScenes(w, timelineFor(w));
  } finally {
    clock.mockRestore();
  }
});
