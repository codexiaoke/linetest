import { describe, expect, it, vi } from 'vitest';
import type { SceneTemplateId } from '@linetest/contracts';
import {
  evalFrame,
  evaluateHtmlCustomScene,
  inspectFrameLayout,
  prepareWorkScenes,
  renderFrameToHtml,
  type HtmlSceneContext,
  type PreparedWorkScenes,
} from '../src/index.js';
import { clip, tall, theme, timelineFor, track, wide, workFor } from './fixtures.js';

const path = 'scenes/card.ts';
const ctx: HtmlSceneContext = {
  clipId: 'card',
  frameIndex: 15,
  localFrame: 15,
  totalFrames: 120,
  progress: 15 / 119,
  width: wide.widthPx,
  height: wide.heightPx,
  fps: { numerator: 30, denominator: 1 },
  theme,
  props: {},
};

async function prepareOverlay(templateId?: SceneTemplateId) {
  const work = workFor(
    track('main', clip('raw', { kind: 'media', assetId: 'video', stream: 'visual' })),
    track('overlay', clip('card', { kind: 'custom_scene', runtime: 'html', path, props: {} })),
    track('voice', clip('voice', { kind: 'narration', text: '画面字幕', words: [] })),
  );
  // 当前作品契约尚未登记未来的 HTML 模板，直接在合成夹具里模拟宿主传给运行时的投影。
  const payload = work.tracks[1]?.clips[0]?.takes[0]?.payload;
  if (templateId && payload?.kind === 'custom_scene') payload.templateId = templateId;
  return prepareWorkScenes(work, timelineFor(work));
}

const region = { y: 0.25, width: 0.125, height: 0.125, confidence: 0.95 };
const shot = {
  faceCount: 1,
  faces: [{ ...region, x: 0.125 }],
  subjects: [{ ...region, x: 0.375, category: 'person' }],
  text: [{ ...region, x: 0.625 }],
  emptyArea: null,
};

function audit(prepared: PreparedWorkScenes, source: string, index = 15) {
  const frame = evalFrame(prepared, index, wide, {}, { [path]: source });
  const measure = vi.fn();
  const measureTargets = vi.fn();
  const issues = inspectFrameLayout(frame, {
    clips: new Map(prepared.clips.map((c) => [c.id, c])),
    shots: new Map([['raw', shot]]),
    measure,
    measureTargets,
  });
  return { frame, issues, measure, measureTargets };
}

const position = `
  function cardBox({ width, height, localFrame }) {
    return { x: width / 8, y: localFrame < 30 ? height / 4 : height / 2, width: width / 8, height: height / 8 };
  }
`;

const direct = `${position}
  export function renderFrame(ctx) {
    return { html: '<b>标题</b>', opaqueBackdrop: false, elements: [{ id: ctx.clipId, box: cardBox(ctx) }] };
  }
  export function measureElements() { throw new Error('已有前景盒，不能重复测量'); }
`;

const measured = `${position}
  export function renderFrame() { return { html: '<b>标题</b>', opaqueBackdrop: false }; }
  export function measureElements(ctx) {
    if (!Object.isFrozen(ctx) || ctx.durationSec !== 4 || ctx.ui.clicks.length) throw new Error('上下文错误');
    const box = cardBox(ctx);
    return [{ id: ctx.clipId, box }, { id: 'bad', box: { ...box, width: NaN } }];
  }
`;

describe('HTML 透明叠层', () => {
  it('透明导出只合成选中片段，净化内容并保留独立、可重现的帧前缀', async () => {
    const source = `export default () => ({
      opaqueBackdrop: false,
      html: '<script>bad()</script><b onclick="bad()">标题</b><a href="javascript:bad()">链接</a><img src="https://bad.test/a"/>',
      css: ':scope{background:red!important}b{background:url(https://bad.test/b);animation:spin 2s}'
    })`;
    const result = evaluateHtmlCustomScene(source, ctx);
    expect(result.opaqueBackdrop).toBe(false);
    const prepared = await prepareOverlay();
    const view = { ...wide, overlayClipIds: new Set(['card']) };
    const render = (index: number) =>
      renderFrameToHtml(evalFrame(prepared, index, view, {}, { [path]: source }));
    const svg = render(15);
    expect(svg).toMatch(/^<svg [^>]*background-color:transparent/);
    expect(svg).not.toMatch(
      /<rect|data-clip-id="(raw|voice)"|<script|onclick|javascript:|bad\.test|spin/,
    );
    expect(svg).toContain('<foreignObject width="1920" height="1080">');
    expect(svg).toContain('<b>标题</b>');
    expect(svg).toMatch(/data-lt-scene="card" style="[^"]*background:transparent!important/);
    expect(svg).toMatch(/data-lt-content="" style="[^"]*background:transparent!important/);
    const prefix = (markup: string) => markup.match(/id="(lt\w+)glow"/)?.[1];
    expect(prefix(svg)).toBeDefined();
    expect(prefix(render(16))).not.toBe(prefix(svg));
    expect(render(15)).toBe(svg);
  });

  it.each([wide, tall])('$aspectRatio 两种上报入口优先取帧内盒，乱序求值结果一致', async (view) => {
    const prepared = await prepareOverlay();
    const evaluate = (source: string, index: number) =>
      evalFrame(prepared, index, view, {}, { [path]: source });
    const frame = evaluate(direct, 15);
    const layer = frame.layers.find((item) => item.clipId === 'card');
    expect(layer?.opaqueBackdrop).toBe(false);
    expect(layer?.elements).toMatchObject([
      { id: 'card', opacity: 1 },
      {
        id: 'card:content',
        box: {
          x: view.widthPx / 8,
          y: view.heightPx / 4,
          width: view.widthPx / 8,
          height: view.heightPx / 8,
        },
      },
    ]);
    expect(evaluate(measured, 15)).toEqual(frame);
    const later = evaluate(measured, 40);
    expect(later.layers[1]?.elements[1]?.box.y).toBe(view.heightPx / 2);
    expect(later).toEqual(evaluate(direct, 40));
    expect(renderFrameToHtml(evaluate(measured, 15))).toBe(renderFrameToHtml(frame));
  });

  it.each([
    `export default () => ({html:'',opaqueBackdrop:false,elements:[]});
     export function measureElements(){throw new Error('空帧也不能重复测量')}`,
    `export default () => ({html:'',opaqueBackdrop:false});
     export function measureElements(){return []}`,
  ])('显式空帧隐藏外壳，保留下层构图目标且不误报压字幕 %#', async (source) => {
    const prepared = await prepareOverlay();
    expect(evaluateHtmlCustomScene(source, ctx).elements).toEqual([]);
    const { frame, issues, measure, measureTargets } = audit(prepared, source, 0);
    expect(frame.layers[1]?.elements).toMatchObject([{ id: 'card', opacity: 0 }]);
    expect(issues).toEqual([]);
    expect(measure).not.toHaveBeenCalled();
    expect(measureTargets).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ kind: 'faces' })]),
    );
  });

  it('没有上报盒时仍绘制 HTML，透明外壳自身不报越界或字幕重叠', async () => {
    const source = `export default () => ({html:'<b>标题</b>',opaqueBackdrop:false})`;
    const { frame, issues, measure } = audit(await prepareOverlay(), source);
    expect(frame.layers[1]?.elements[0]?.opacity).toBe(1);
    expect(issues).toEqual([]);
    expect(measure).not.toHaveBeenCalled();
  });
});

it.each([
  'html_talking_editorial_card' as SceneTemplateId,
  'canvas_chapter_title',
  undefined,
] as const)(
  '透明声明优先于模板分类，逐盒检查目标、字幕和安全区并对空位采样（%s）',
  async (templateId) => {
    const prepared = await prepareOverlay(templateId);
    const source = `
      export function renderFrame({clipId, width, height}) {
        const element = (id, x, y) => ({id, box:{x:width*x, y:height*y, width:width/8, height:height/8}});
        return { html:'<b>标题</b>', opaqueBackdrop:false, elements:[
          element(clipId, 0.125, 0.25), element('body', 0.375, 0.25), element('text', 0.625, 0.25),
          element('caption', 0.4375, 0.8125), element('edge', -0.0625, 0.5)
        ] };
      }`;
    const { issues, measure } = audit(prepared, source);
    expect(issues.map(({ kind, elementIds }) => [kind, elementIds])).toEqual([
      ['face_occluded', ['card', 'raw']],
      ['subject_occluded', ['card', 'raw']],
      ['text_occluded', ['card', 'raw']],
      ['outside_safe_area', ['edge']],
      ['overlap', ['caption', 'voice']],
    ]);
    expect(measure).toHaveBeenCalledTimes(5);
    for (const [i, kind] of ['faces', 'subjects', 'text'].entries()) {
      const box = { x: 0.125 + i * 0.25, y: 0.25, width: 0.125, height: 0.125 };
      expect(measure).toHaveBeenNthCalledWith(i + 1, 'card', { box, targets: [{ kind, box }] });
    }
    const safe = audit(prepared, measured, 40);
    expect(safe.issues).toEqual([]);
    expect(safe.measure).toHaveBeenCalledExactlyOnceWith('card', {
      box: { x: 0.125, y: 0.5, width: 0.125, height: 0.125 },
      targets: [],
    });
  },
);

it('缺省和显式实底保留旧舞台的遮蔽、布局探测和 SVG，不把空数组当作透明帧', async () => {
  const prepared = await prepareOverlay('canvas_chapter_title');
  const source = `export default () => ({html:'<main>页面</main>',elements:[]})`;
  const legacy = audit(prepared, source);
  expect(legacy.frame.layers[1]).not.toHaveProperty('opaqueBackdrop');
  expect(legacy.frame.layers[1]?.elements[0]?.opacity).toBe(1);
  expect(legacy.measureTargets).toHaveBeenCalledWith([]);
  expect(legacy.issues.map((i) => i.kind)).toEqual(['outside_safe_area', 'overlap']);
  const solid = audit(prepared, source.replace('elements:[]', 'opaqueBackdrop:true'));
  expect(solid.frame).toEqual(legacy.frame);
  const svg = renderFrameToHtml(legacy.frame);
  expect(svg).not.toContain('background:transparent');
  expect(renderFrameToHtml(solid.frame)).toBe(svg);
});

it.each([
  'Math.random()',
  'Date.now()',
  'new Date()',
  'performance.now()',
  'window',
  'document',
  'crypto.randomUUID()',
])('HTML 测量入口拒绝读取 %s', (expression) => {
  const source = `export default () => ({html:'',opaqueBackdrop:false});
      export function measureElements(){return ${expression}}`;
  expect(() => evaluateHtmlCustomScene(source, ctx)).toThrow(/禁止/);
});
