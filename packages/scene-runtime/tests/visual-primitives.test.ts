import { expect, it } from 'vitest';
import {
  evalFrame,
  inspectFrameLayout,
  prepareWorkScenes,
  renderFrameToHtml,
} from '../src/index.js';
import { clip, track, wide, tall, timelineFor, workFor } from './fixtures.js';

const work = () =>
  workFor(
    track(
      'main',
      clip('scene', {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'code_stepper',
            id: 'code',
            language: 'typescript',
            steps: ['const count = 123; // 键', "const next = 'ok';\nconst count = 123;"],
          },
          { kind: 'terminal_box', id: 'shell', lines: ['$ pnpm test', '✓ passed'] },
          {
            kind: 'diagram_graph',
            id: 'graph',
            nodes: [
              { id: 'a', label: '开始' },
              { id: 'b', label: '结束' },
            ],
            edges: [{ id: 'e', from: 'a', to: 'b', label: '继续' }],
          },
        ],
        actions: [],
      }),
    ),
  );

it.each(['#101215', '#ffffff'])(
  '作品底色 %s 的语法色固化并经实际 SVG 入口输出',
  async (background) => {
    const w = work();
    w.visualTheme.background = background;
    w.visualTheme.foreground = background === '#ffffff' ? '#202020' : '#ffffff';
    const prepared = await prepareWorkScenes(w, timelineFor(w));
    const payload = prepared.clips[0]?.payload;
    const code = payload?.kind === 'primitive_scene' && payload.objects[0];
    if (!code || code.kind !== 'code_stepper') throw Error('缺少代码');
    const tokens = code.keyedSteps[0]?.tokens ?? [];
    const colors = new Set(tokens.flatMap((t) => (t.color ? [t.color] : [])));
    expect(colors.size).toBeGreaterThanOrEqual(3);
    expect(tokens.find((t) => t.text === 'const')?.color?.toLowerCase()).toBe(
      background === '#ffffff' ? '#cf222e' : '#ff7b72',
    );
    expect(Object.isFrozen(tokens[0])).toBe(true);
    const svg = renderFrameToHtml(evalFrame(prepared, 0, wide));
    for (const color of colors) expect(svg).toContain(`fill="${color}"`);
    expect(svg).not.toMatch(/textLength|lengthAdjust|--ui-/);
    expect(svg).toContain('ui-monospace');
    expect(svg).toContain('rx="14"');
    expect(svg).toContain('marker-end=');
    expect(svg).toMatch(/d="M[^"]*C/);
    expect(svg).toContain('<radialGradient');
    expect(svg).toContain('<pattern');
    expect(svg).toContain('text-anchor="middle"');
    const middle = renderFrameToHtml(evalFrame(prepared, 36, wide));
    evalFrame(prepared, 99, tall);
    expect(renderFrameToHtml(evalFrame(prepared, 36, wide))).toBe(middle);
    expect(renderFrameToHtml(evalFrame(prepared, 0, wide))).toBe(svg);
  },
);

it('窗口标题、行号与留白在横竖版都不触发误报，命令与通过提示独立着色', async () => {
  const w = work();
  const prepared = await prepareWorkScenes(w, timelineFor(w));
  for (const view of [wide, tall]) {
    const frame = evalFrame(prepared, 90, view);
    expect(inspectFrameLayout(frame)).toEqual([]);
    const parts = frame.layers[0]?.elements.find((e) => e.id === 'shell')?.parts;
    expect(parts).toContainEqual(
      expect.objectContaining({ text: '$', ink: 'accent', fontFamily: 'mono' }),
    );
    expect(parts).toContainEqual(expect.objectContaining({ text: '✓ passed', ink: 'accent' }));
  }
});

it('代码步骤含首尾空行时，行号覆盖空行，移动 token 在两步之间沿原键插值', async () => {
  const w = workFor(
    track(
      'main',
      clip('scene', {
        kind: 'primitive_scene',
        actions: [],
        objects: [
          {
            id: 'code',
            kind: 'code_stepper',
            language: 'typescript',
            steps: ['const keep = 1;\n', '\nconst keep = 2;\n'],
          },
        ],
      }),
    ),
  );
  const prepared = await prepareWorkScenes(w, timelineFor(w));
  const at = (frame: number) =>
    evalFrame(prepared, frame, wide).layers[0]?.elements[0]?.parts.filter(
      (p) => p.kind === 'text',
    ) ?? [];
  const start = at(0),
    middle = at(30),
    end = at(60);
  expect(start.filter((p) => p.chrome).map((p) => p.text)).toEqual(['typescript', '1', '2']);
  expect(end.filter((p) => p.chrome).map((p) => p.text)).toEqual(['typescript', '1', '2', '3']);
  const keep = start.find((p) => p.text === 'keep');
  const moved = end.find((p) => p.key === keep?.key);
  const moving = middle.find((p) => p.key === keep?.key);
  if (!keep || !moved || !moving) throw Error('缺少跨步标识符');
  expect(moved.box.y).toBeGreaterThan(keep.box.y);
  expect(moving.box.y).toBeCloseTo((keep.box.y + moved.box.y) / 2);
  expect(moving.box.x).toBeCloseTo(keep.box.x);
  expect(middle.find((p) => p.text === '2' && !p.chrome)?.opacity).toBe(0.5);
});

it('队列和矩阵仅点亮目标格，说明卡保留粗体标题，公式在卡片中央', async () => {
  const w = workFor(
    track(
      'main',
      clip('scene', {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'queue_track',
            id: 'q',
            items: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
          },
          { kind: 'matrix_grid', id: 'm', cells: [[0, 1]] },
          { kind: 'callout_card', id: 'c', title: '解释', body: '正文' },
          { kind: 'math_formula', id: 'f', latex: 'x^2' },
        ],
        actions: [
          {
            id: 'hq',
            kind: 'highlight',
            targetId: 'q',
            params: { itemId: 'b' },
            timing: { atTick: 0 },
            durationTicks: 0,
          },
          {
            id: 'hm',
            kind: 'highlight',
            targetId: 'm',
            params: { row: 0, column: 1 },
            timing: { atTick: 0 },
            durationTicks: 0,
          },
        ],
      }),
    ),
  );
  const prepared = await prepareWorkScenes(w, timelineFor(w));
  const frame = evalFrame(prepared, 20, wide);
  const objects = frame.layers[0]?.elements ?? [];
  for (const cells of objects.filter((e) => e.id === 'q' || e.id === 'm')) {
    const selected = cells.parts.filter((p) => p.kind === 'rect' && p.stroke === 'accent');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ rx: 8, box: { x: expect.any(Number) } });
    expect(selected[0]?.kind === 'rect' && selected[0].box.x).toBeGreaterThan(cells.width / 2 - 1);
  }
  expect(objects.find((e) => e.id === 'c')?.parts).toContainEqual(
    expect.objectContaining({ text: '解释', fontWeight: 700 }),
  );
  const card = objects.find((e) => e.id === 'f');
  const formula = card?.parts.find((p) => p.kind === 'formula');
  if (!formula || !card) throw Error('缺少公式');
  expect(formula.box.x + formula.box.width / 2).toBeCloseTo(card.width / 2);
  expect(formula.box.y + formula.box.height / 2).toBeCloseTo(card.height / 2);
  // 升级后默认公式字号至少为原基础字号（1080 * 0.038 = 41.04px）的两倍，确保大字号清晰可读。
  expect(formula.fontPx).toBeGreaterThanOrEqual(82);
  expect(inspectFrameLayout(frame)).toEqual([]);
});

it('升级后的 math_formula 大字号居中且无截断，diagram_graph 连线具备高亮度与宽线宽', async () => {
  const w = workFor(
    track(
      'main',
      clip('upgraded-formula', {
        kind: 'primitive_scene',
        objects: [
          { kind: 'math_formula', id: 'f-main', latex: 'P_{\\text{acc}}(x) = \\min(1, p(x)/q(x))' },
        ],
        actions: [],
      }),
    ),
  );
  const preparedF = await prepareWorkScenes(w, timelineFor(w));
  const frameF = evalFrame(preparedF, 10, wide);
  const elemF = frameF.layers[0]?.elements.find((e) => e.id === 'f-main');
  const partF = elemF?.parts.find((p) => p.kind === 'formula');
  if (!elemF || !partF) throw Error('缺少升级公式');
  expect(partF.fontPx).toBeGreaterThanOrEqual(80);
  expect(partF.box.x + partF.box.width / 2).toBeCloseTo(elemF.width / 2);
  expect(partF.box.y + partF.box.height / 2).toBeCloseTo(elemF.height / 2);
  expect(inspectFrameLayout(frameF)).toEqual([]);
  expect(renderFrameToHtml(frameF)).toContain('font-weight:600');

  const wg = workFor(
    track(
      'main',
      clip('upgraded-graph', {
        kind: 'primitive_scene',
        objects: [
          {
            kind: 'diagram_graph',
            id: 'g-main',
            nodes: [
              { id: 'n1', label: '草稿模型' },
              { id: 'n2', label: '并行验收' },
              { id: 'n3', label: '输出分布' },
            ],
            edges: [
              { id: 'e1', from: 'n1', to: 'n2', label: 'K 格草稿' },
              { id: 'e2', from: 'n2', to: 'n3', label: '分布对齐' },
            ],
          },
        ],
        actions: [],
      }),
    ),
  );
  const preparedG = await prepareWorkScenes(wg, timelineFor(wg));
  const frameG = evalFrame(preparedG, 10, wide);
  const elemG = frameG.layers[0]?.elements.find((e) => e.id === 'g-main');
  const paths = elemG?.parts.filter((p) => p.kind === 'path') ?? [];
  const mainEdges = paths.filter((p) => p.arrowEnd);
  const glowUnderlays = paths.filter((p) => !p.arrowEnd);
  expect(mainEdges).toHaveLength(2);
  expect(glowUnderlays).toHaveLength(2);
  for (const edge of mainEdges) {
    expect(edge.strokePx).toBeGreaterThanOrEqual(3.4);
    expect(edge.opacity).toBe(1);
    expect(edge.ink).toBe('accent');
  }
  const firstMainEdge = mainEdges[0];
  if (!firstMainEdge) throw Error('缺少主连线');
  for (const glow of glowUnderlays) {
    expect(glow.strokePx).toBeGreaterThan(firstMainEdge.strokePx);
    expect(glow.opacity).toBeGreaterThan(0.15);
  }
  expect(inspectFrameLayout(frameG)).toEqual([]);
});
