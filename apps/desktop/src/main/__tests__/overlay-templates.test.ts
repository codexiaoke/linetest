import {
  DEFAULT_WORK_VISUAL_THEME,
  OVERLAY_TEMPLATE_IDS,
  type OverlayTemplateId,
} from '@linetest/contracts';
import { compileCustomSceneModule, computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import { transpileCustomSceneSource } from '../custom-scene-compiler.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { currentWork, withMediaWork } from './media-fixtures.js';

const callout = {
  title: '四个关键步骤',
  points: [
    { label: '第一条', detail: '非常长的说明'.repeat(20) },
    { label: '第二条', highlight: true },
    { label: '第三条', detail: '保留细节' },
    { label: '第四条' },
  ],
};

it('示例、自定义字段与省略的选项均通过各自的参数契约', () => {
  for (const id of OVERLAY_TEMPLATE_IDS) {
    const { defaultProps } = buildSceneTemplate(id);
    expect(buildSceneTemplate(id, defaultProps).defaultProps).toEqual(defaultProps);
  }
  expect(
    buildSceneTemplate('overlay_keyword_pop', { keyword: '  关键字  ', accentColor: '#abc' })
      .defaultProps,
  ).toEqual({ keyword: '关键字', accentColor: '#abc', placement: 'top_right' });
  expect(buildSceneTemplate('overlay_talking_callout', callout).defaultProps).toMatchObject({
    ...callout,
    placement: 'right',
    revealMode: 'stagger',
  });
});

it('拒绝越界、未知字段和非递增节拍，报错定位到字段或数组下标', () => {
  for (const [props, field] of [
    [{}, 'keyword'],
    [{ keyword: '字'.repeat(19) }, 'keyword'],
    [{ keyword: '词', subtitle: '字'.repeat(25) }, 'subtitle'],
    [{ keyword: '词', accentColor: 'red' }, 'accentColor'],
    [{ keyword: '词', placement: 'middle' }, 'placement'],
    [{ keyword: '词', extra: true }, 'extra'],
  ] as const)
    expect(() => buildSceneTemplate('overlay_keyword_pop', props)).toThrow(field);
  for (const [props, field] of [
    [{ title: '字'.repeat(23) }, 'title'],
    [{ points: [] }, 'points'],
    [{ points: [...callout.points, { label: '多余' }] }, 'points'],
    [{ points: [{ label: ' ' }] }, 'points[0].label'],
    [{ points: [{ label: '词', action: '其他' }] }, 'action'],
    [{ beats: [0, 0] }, 'beats[1]'],
    [{ beats: [0.5, 0.4] }, 'beats[1]'],
    [{ beats: [-0.01] }, 'beats[0]'],
    [{ beats: [1.01] }, 'beats[0]'],
  ] as Array<[Parameters<typeof buildSceneTemplate>[1], string]>) {
    expect(() => buildSceneTemplate('overlay_talking_callout', { ...callout, ...props })).toThrow(
      field,
    );
  }
});

// 记录宿主 Canvas 接口收到的绘制指令、颜色、坐标和字形宽度，比较乱序回看后的输出。
function frameRenderer(
  id: OverlayTemplateId,
  props: Parameters<typeof buildSceneTemplate>[1],
  width: number,
  height: number,
) {
  const { code, defaultProps } = buildSceneTemplate(id, props);
  const mod = compileCustomSceneModule(
    transpileCustomSceneSource(code, id + '.ts', 'canvas2d'),
    'canvas2d',
  );
  return (frame: number) => {
    const operations: unknown[][] = [];
    const texts: string[] = [];
    const alphaStack: number[] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        operations.push([name, ...args]);
      };
    const g = {
      font: '',
      fillStyle: '',
      globalAlpha: 1,
      save() {
        alphaStack.push(this.globalAlpha);
        record('save')();
      },
      restore() {
        this.globalAlpha = alphaStack.pop() ?? 1;
        record('restore')();
      },
      translate: record('translate'),
      scale: record('scale'),
      beginPath: record('beginPath'),
      roundRect: record('roundRect'),
      stroke: record('stroke'),
      fill() {
        record('fill')(this.fillStyle, this.globalAlpha);
      },
      measureText(text: string) {
        const size = Number(this.font.match(/([\d.]+)px/)?.[1]);
        return { width: Array.from(text).length * size };
      },
      fillText(text: string, x: number, y: number, maxWidth: number) {
        expect(this.measureText(text).width).toBeLessThanOrEqual(maxWidth);
        texts.push(text);
        record('fillText')(text, x, y, maxWidth, this.fillStyle, this.globalAlpha);
      },
    };
    const ctx = {
      ctx2d: g,
      clear: record('clear'),
      frameIndex: frame,
      localFrame: frame,
      totalFrames: 101,
      progress: frame / 100,
      width,
      height,
      fps: { numerator: 30, denominator: 1 },
      theme: DEFAULT_WORK_VISUAL_THEME,
      props: defaultProps,
    };
    mod.renderFrame(ctx);
    const boxes = mod.measureElements?.(ctx) as {
      box: { x: number; y: number; width: number; height: number };
      opaqueBackdrop: boolean;
    }[];
    return { operations, texts, boxes };
  };
}

it.each([
  { width: 1920, height: 1080, aspectRatio: '16:9' },
  { width: 1080, height: 1920, aspectRatio: '9:16' },
] as const)(
  '$aspectRatio 所有位置按帧透明重绘，绘制范围与测量一致且避开两行字幕',
  ({ width, height, aspectRatio }) => {
    const bottom =
      computeSubtitleOccupiedBounds(
        { aspectRatio, widthPx: width, heightPx: height },
        { mainLines: 2 },
      ).topPx -
      height * 0.04;
    for (const id of OVERLAY_TEMPLATE_IDS) {
      const keyword = id === 'overlay_keyword_pop';
      for (const placement of keyword
        ? ['top_left', 'top_right', 'top_center', 'lower_third']
        : ['left', 'right', 'top_right']) {
        const render = frameRenderer(
          id,
          keyword
            ? {
                placement,
                keyword: '关'.repeat(18),
                subtitle: '注'.repeat(24),
                kicker: '分类',
                badge: '3×',
              }
            : { ...callout, placement },
          width,
          height,
        );
        const middle = render(65);
        expect(middle.texts.length).toBeGreaterThan(2);
        expect(middle.operations).toContainEqual(['fill', DEFAULT_WORK_VISUAL_THEME.accent, 1]);
        for (const frame of [0, 1, 8, 25, 94, 99, 100]) {
          const { operations, boxes } = render(frame);
          expect(operations[0]).toEqual(['clear']);
          if (frame === 0 || frame === 100) {
            expect(operations).toHaveLength(1);
            expect(boxes).toEqual([]);
            continue;
          }
          expect(boxes).toHaveLength(1);
          const measured = boxes[0];
          if (!measured) throw new Error('缺少可见卡片的测量框');
          expect(measured.opaqueBackdrop).toBe(false);
          const box = measured.box;
          expect(operations).toContainEqual(['translate', box.x, box.y]);
          const unit = Math.min(width, height) / 1080;
          expect(operations).toContainEqual([
            'roundRect',
            0,
            4,
            box.width / unit,
            box.height / unit - 4,
            22,
          ]);
          expect(box.x).toBeGreaterThanOrEqual(width * 0.04);
          expect(box.x + box.width).toBeLessThanOrEqual(width * 0.96);
          expect(box.y).toBeGreaterThanOrEqual(height * 0.04);
          expect(box.y + box.height).toBeLessThanOrEqual(bottom + 1e-8);
          // 中轴人像处保持透明，居中的标签仅可出现在上方或下三分区。
          expect(
            box.x > width / 2 ||
              box.x + box.width < width / 2 ||
              box.y + box.height < height * 0.35 ||
              box.y > height * 0.55,
          ).toBe(true);
        }
        expect(render(65)).toEqual(middle);
      }
    }
  },
);

it('各要点可随片段进度、默认节奏或同时亮出', () => {
  const beats = frameRenderer(
    'overlay_talking_callout',
    { ...callout, revealMode: 'beats', beats: [0, 0.35, 0.55, 0.8] },
    1920,
    1080,
  );
  expect(beats(34).texts).toContain('第一条');
  expect(beats(34).texts).not.toContain('第二条');
  expect(beats(36).texts).toContain('第二条');
  expect(beats(79).texts).not.toContain('第四条');
  expect(beats(81).texts).toContain('第四条');
  const stagger = frameRenderer('overlay_talking_callout', callout, 1080, 1920);
  expect(stagger(10).texts).not.toContain('第四条');
  expect(stagger(75).texts).toContain('第四条');
  const all = frameRenderer(
    'overlay_talking_callout',
    { ...callout, revealMode: 'all' },
    1080,
    1920,
  );
  expect(all(10).texts).toContain('第四条');
});

it('桌面端缺省投放叠加轨，缺轨后回退主画轨', async () => {
  await withMediaWork(async (host) => {
    const insert = (templateId: OverlayTemplateId) =>
      host.dispatch({ type: 'insert_scene_template', templateId, startTick: 0 });
    await insert('overlay_keyword_pop');
    const overlay = currentWork(host).tracks.find((t) => t.kind === 'overlay');
    if (!overlay) throw new Error('缺少叠加轨');
    expect(overlay.clips[0]?.takes[0]?.payload).toMatchObject({
      templateId: 'overlay_keyword_pop',
    });
    await host.dispatch({ type: 'undo' });
    await host.dispatch({
      type: 'command',
      command: { type: 'remove_track', trackId: overlay.id },
    });
    await insert('overlay_talking_callout');
    expect(
      currentWork(host).tracks.find((t) => t.kind === 'main')?.clips[0]?.takes[0]?.payload,
    ).toMatchObject({ templateId: 'overlay_talking_callout' });
  });
});
