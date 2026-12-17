import {
  DEFAULT_WORK_VISUAL_THEME,
  isNewsProductOverlayId,
  OVERLAY_TEMPLATE_IDS,
  type OverlayTemplateId,
} from '@linetest/contracts';
import { compileCustomSceneModule, computeSubtitleOccupiedBounds } from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { buildSceneTemplate } from '../stage/scene-templates.js';
import {
  acceptEdit,
  applyFixture,
  currentWork,
  withTemplateWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

const callout = {
  title: '四个关键步骤',
  points: [
    { label: '第一条', detail: '非常长的说明'.repeat(20) },
    { label: '第二条', highlight: true },
    { label: '第三条', detail: '保留细节' },
    { label: '第四条' },
  ],
};

export const vlogCases = [
  ...['top_left', 'top_right', 'bottom_left', 'bottom_right'].map((placement, i) => ({
    id: 'overlay_polaroid_note' as const,
    props: {
      placement,
      title: '夏'.repeat(16),
      note: '记'.repeat(28),
      date: '日'.repeat(16),
      tiltDegrees: i % 2 === 0 ? -6 : 6,
    },
  })),
  ...['center', 'bottom_left'].map((placement) => ({
    id: 'overlay_chapter_card' as const,
    props: {
      placement,
      chapter: '章'.repeat(16),
      title: '海'.repeat(16),
      subtitle: '潮'.repeat(32),
    },
  })),
  {
    id: 'overlay_camera_rec' as const,
    props: { cameraLabel: '机'.repeat(24), meta: '光'.repeat(32), timecodeOffsetSec: 3599 },
  },
  ...['center', 'top_left', 'bottom_left'].map((placement) => ({
    id: 'overlay_vlog_title' as const,
    props: { placement, title: '盛'.repeat(18), subtitle: '海'.repeat(36), meta: '岸'.repeat(28) },
  })),
  ...['top_left', 'top_right', 'bottom_left'].map((placement) => ({
    id: 'overlay_location_stamp' as const,
    props: {
      placement,
      location: '湾'.repeat(20),
      timeLabel: '时'.repeat(16),
      caption: '风'.repeat(24),
    },
  })),
];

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
  ] as const) {
    expect(() => buildSceneTemplate('overlay_keyword_pop', props)).toThrow(field);
  }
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

it('旅行模板接受最小参数，拒绝越界和不属于该模板的字段', () => {
  expect(buildSceneTemplate('overlay_vlog_title', { title: '片名' }).defaultProps).toEqual({
    title: '片名',
    placement: 'center',
  });
  expect(buildSceneTemplate('overlay_location_stamp', { location: '海湾' }).defaultProps).toEqual({
    location: '海湾',
    placement: 'top_left',
  });
  expect(buildSceneTemplate('overlay_letterbox_caption', {}).defaultProps).toEqual({});
  expect(buildSceneTemplate('overlay_camera_rec', {}).defaultProps).toEqual({
    timecodeOffsetSec: 0,
    showCrosshair: false,
  });
  expect(buildSceneTemplate('overlay_polaroid_note', { title: '旅途' }).defaultProps).toEqual({
    title: '旅途',
    placement: 'top_right',
    tiltDegrees: 2.4,
  });
  expect(
    buildSceneTemplate('overlay_chapter_card', { chapter: 'II', title: '晚风' }).defaultProps,
  ).toEqual({ chapter: 'II', title: '晚风', placement: 'center' });
  for (const [id, fields, key] of [
    ['overlay_letterbox_caption', { filmStock: '字'.repeat(25) }, 'filmStock'],
    ['overlay_camera_rec', { cameraLabel: '字'.repeat(25) }, 'cameraLabel'],
    ['overlay_camera_rec', { meta: '字'.repeat(33) }, 'meta'],
    ['overlay_camera_rec', { timecodeOffsetSec: -1 }, 'timecodeOffsetSec'],
    ['overlay_camera_rec', { timecodeOffsetSec: Infinity }, 'timecodeOffsetSec'],
    ['overlay_camera_rec', { showCrosshair: 1 }, 'showCrosshair'],
    ['overlay_polaroid_note', { title: '' }, 'title'],
    ['overlay_polaroid_note', { note: '字'.repeat(29) }, 'note'],
    ['overlay_polaroid_note', { date: '字'.repeat(17) }, 'date'],
    ['overlay_polaroid_note', { tiltDegrees: -6.01 }, 'tiltDegrees'],
    ['overlay_polaroid_note', { tiltDegrees: 6.01 }, 'tiltDegrees'],
    ['overlay_chapter_card', { chapter: '字'.repeat(17) }, 'chapter'],
    ['overlay_chapter_card', { title: ' ' }, 'title'],
    ['overlay_chapter_card', { subtitle: '字'.repeat(33) }, 'subtitle'],
    ['overlay_chapter_card', { placement: 'bottom_right' }, 'placement'],
    ['overlay_vlog_title', { title: ' ' }, 'title'],
    ['overlay_vlog_title', { title: '片'.repeat(19) }, 'title'],
    ['overlay_vlog_title', { subtitle: '字'.repeat(37) }, 'subtitle'],
    ['overlay_vlog_title', { meta: '字'.repeat(29) }, 'meta'],
    ['overlay_vlog_title', { placement: 'top_right' }, 'placement'],
    ['overlay_location_stamp', { location: ' ' }, 'location'],
    ['overlay_location_stamp', { location: '地'.repeat(21) }, 'location'],
    ['overlay_location_stamp', { timeLabel: '字'.repeat(17) }, 'timeLabel'],
    ['overlay_location_stamp', { caption: '字'.repeat(25) }, 'caption'],
    ['overlay_location_stamp', { placement: 'center' }, 'placement'],
    ['overlay_letterbox_caption', { caption: '字'.repeat(33) }, 'caption'],
    ['overlay_letterbox_caption', { dateStamp: '字'.repeat(19) }, 'dateStamp'],
    ['overlay_letterbox_caption', { barHeightRatio: 0.059 }, 'barHeightRatio'],
    ['overlay_letterbox_caption', { barHeightRatio: 0.141 }, 'barHeightRatio'],
    ['overlay_letterbox_caption', { barOpacity: 0.54 }, 'barOpacity'],
    ['overlay_letterbox_caption', { barOpacity: 1.01 }, 'barOpacity'],
  ] as const) {
    const defaults = buildSceneTemplate(id).defaultProps;
    expect(() => buildSceneTemplate(id, { ...defaults, ...fields })).toThrow(key);
  }
  for (const id of OVERLAY_TEMPLATE_IDS) {
    const defaults = buildSceneTemplate(id).defaultProps;
    expect(() => buildSceneTemplate(id, { ...defaults, extra: true })).toThrow('extra');
    expect(() => buildSceneTemplate(id, { ...defaults, accentColor: 'blue' })).toThrow(
      'accentColor',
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
      arc: record('arc'),
      fillRect: record('fillRect'),
      clip: record('clip'),
      rect: record('rect'),
      moveTo: record('moveTo'),
      lineTo: record('lineTo'),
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
        if (!isNewsProductOverlayId(id)) {
          expect(this.measureText(text).width).toBeLessThanOrEqual(maxWidth);
        }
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
    for (const id of ['overlay_keyword_pop', 'overlay_talking_callout'] as const) {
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

interface MeasuredOverlayBox {
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly opaqueBackdrop: boolean;
}

function assertVlogMeasuredBox(
  entry: MeasuredOverlayBox,
  context: {
    readonly id: OverlayTemplateId;
    readonly placement: string | undefined;
    readonly frame: number;
    readonly width: number;
    readonly height: number;
    readonly subtitleLimit: number;
  },
) {
  const { box, opaqueBackdrop } = entry;
  const { id, placement, frame, width, height, subtitleLimit } = context;
  expect(opaqueBackdrop).toBe(false);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  if (id === 'overlay_letterbox_caption') {
    const ratio = height > width ? 0.065 : 0.095;
    expect(box.x).toBe(0);
    expect(box.width).toBe(width);
    expect(box.height).toBeLessThanOrEqual(height * ratio);
    if (frame >= 8 && frame <= 92) expect(box.height).toBeCloseTo(height * ratio);
    expect(box.y === 0 || box.y + box.height === height).toBe(true);
    return;
  }
  if (placement?.startsWith('top_')) expect(box.y).toBeGreaterThanOrEqual(height * 0.135);
  expect(box.y + box.height).toBeLessThanOrEqual(subtitleLimit + 1e-8);
  if (placement === 'center') expect(box.x + box.width / 2).toBeCloseTo(width / 2);
  if (placement === 'top_right') expect(box.x + box.width).toBeCloseTo(width * 0.94);
}

it.each([
  { width: 1920, height: 1080, aspectRatio: '16:9' },
  { width: 1080, height: 1920, aspectRatio: '9:16' },
] as const)(
  '$aspectRatio 旅行包装避开黑边及字幕，宽银幕模板仅占上下沿',
  ({ width, height, aspectRatio }) => {
    const subtitleLimit =
      computeSubtitleOccupiedBounds(
        { widthPx: width, heightPx: height, aspectRatio },
        { mainLines: 2 },
      ).topPx -
      height * 0.04;
    const cases = [...vlogCases, { id: 'overlay_letterbox_caption' as const, props: {} }];
    for (const { id, props } of cases) {
      const built = buildSceneTemplate(id, props);
      const mod = compileCustomSceneModule(
        transpileCustomSceneSource(built.code, id + '.ts', 'canvas2d'),
        'canvas2d',
      );
      const placement = 'placement' in props ? props.placement : undefined;
      for (const frame of [65, 0, 3, 8, 25, 95, 100, 65]) {
        const ctx = {
          frameIndex: frame,
          localFrame: frame,
          totalFrames: 101,
          progress: frame / 100,
          width,
          height,
          props: built.defaultProps,
          theme: DEFAULT_WORK_VISUAL_THEME,
          fps: { numerator: 30, denominator: 1 },
        };
        const boxes = (mod.measureElements?.(ctx) ?? []) as MeasuredOverlayBox[];
        if (frame === 0 || frame === 100) {
          expect(boxes).toEqual([]);
          continue;
        }
        if (id === 'overlay_camera_rec') {
          expect(boxes).toHaveLength(4);
          boxes.forEach(({ box }) => {
            expect(box.y).toBeGreaterThanOrEqual(height * 0.135);
            expect(box.y + box.height).toBeLessThanOrEqual(height * 0.87);
          });
        } else {
          expect(boxes).toHaveLength(id === 'overlay_letterbox_caption' ? 2 : 1);
        }
        for (const measured of boxes) {
          assertVlogMeasuredBox(measured, { id, placement, frame, width, height, subtitleLimit });
        }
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

it('导演模板卡可指定叠加轨，缺轨时自动新建叠加轨而不落入主画轨', async () => {
  await withTemplateWork(async (host) => {
    const insert = (templateId: OverlayTemplateId) =>
      acceptEdit(host, 'propose_scene', {
        kind: 'template',
        summary: '包装',
        templateId,
        startTick: 0,
        trackId: currentWork(host).tracks.find((t) => t.kind === 'overlay')?.id,
      });

    const overlay = currentWork(host).tracks.find((t) => t.kind === 'overlay');
    if (!overlay) throw new Error('缺少叠加轨');
    for (const id of OVERLAY_TEMPLATE_IDS) {
      await insert(id);
      const clip = currentWork(host).tracks.find((t) => t.id === overlay.id)?.clips[0];
      expect(clip?.takes[0]?.payload).toMatchObject({ templateId: id, runtime: 'canvas2d' });
      expect(clip?.range).toEqual({
        startTick: 0,
        endTick: buildSceneTemplate(id).meta.durationTicks,
      });
      await host.dispatch({ type: 'undo' });
    }
    applyFixture(host, { type: 'remove_track', trackId: overlay.id });
    await insert('overlay_talking_callout');
    expect(
      currentWork(host).tracks.find((t) => t.kind === 'overlay')?.clips[0]?.takes[0]?.payload,
    ).toMatchObject({ templateId: 'overlay_talking_callout' });
    expect(currentWork(host).tracks.find((t) => t.kind === 'main')?.clips).toHaveLength(0);
  });
});

it('滚动快讯跨过整组循环点仍匀速，固定标签不动', () => {
  const render = frameRenderer('overlay_news_ticker', { items: ['甲'], speed: 150 }, 1920, 1080);
  const xs = (frame: number, label: string) =>
    render(frame)
      .operations.filter(([op, value]) => op === 'fillText' && value === label)
      .map((op) => op[2]);
  for (const frame of [25, 26, 27]) {
    expect(xs(frame, '快讯')).toEqual([64]);
    expect(xs(frame, '甲').slice(0, 3)).toEqual([152, 282, 412].map((x) => x - 5 * (frame - 26)));
  }
  expect(render(78)).toEqual(render(26));
});

it('参数计数从零开始，乱序回看后末帧仍精确到目标小数位', () => {
  const props = {
    title: '实测',
    rows: [
      { name: '续航', value: 120 },
      { name: '降温', value: -2.75, unit: '℃' },
    ],
  };
  const render = frameRenderer('overlay_spec_card', { ...props, countUp: true }, 1080, 1920);
  const final = render(100);
  expect(final.texts).toEqual(['实测', '续航', '120', '降温', '-2.75', '℃']);
  expect(render(0).texts).toEqual(['实测', '续航', '0', '降温', '0.00', '℃']);
  expect(Number(render(8).texts[2])).toBeGreaterThan(0);
  expect(Number(render(8).texts[2])).toBeLessThan(120);
  expect(render(100)).toEqual(final);
  expect(frameRenderer('overlay_spec_card', props, 1080, 1920)(0).texts).toEqual(final.texts);
});

it('引语保留 60 字原文，连续标点不被挤到行首', () => {
  const quote = '字'.repeat(20) + '，。' + '文'.repeat(18) + '？！' + '尾'.repeat(18);
  const render = frameRenderer(
    'overlay_quote_card',
    { quote, author: '作者', placement: 'left' },
    1080,
    1920,
  );
  const lines = render(50).texts.slice(1, -1);
  expect(lines).toHaveLength(3);
  expect(lines.join('')).toBe(quote);
  expect(lines.every((line) => !/[，。？！]/.test(line.charAt(0)))).toBe(true);
});

it('角标整段常驻，直播红点按帧确定性呼吸闪烁，关掉直播后隐藏红点与直播字样', () => {
  const live = frameRenderer(
    'overlay_news_bug',
    { title: '新闻', live: true, timeLabel: '12:30' },
    1920,
    1080,
  );
  expect(live(0).texts).toEqual(['直播', '新闻', '12:30']);
  expect(live(50).texts).toEqual(['直播', '新闻', '12:30']);
  expect(live(100).texts).toEqual(['直播', '新闻', '12:30']);
  // 30fps 下直播红点随时间确定性呼吸闪烁，半周期与初相位亮度不同，整周期回归同亮度。
  const redFillAlpha = (frame: number) =>
    live(frame).operations.find((op) => op[0] === 'fill' && op[1] === '#f34c52')?.[2];
  expect(Number(redFillAlpha(0))).toBeCloseTo(Number(redFillAlpha(30)), 6);
  expect(Number(redFillAlpha(0))).not.toBeCloseTo(Number(redFillAlpha(8)), 2);
  const plain = frameRenderer('overlay_news_bug', { title: '新闻' }, 1080, 1920);
  expect(plain(50).texts).toEqual(['新闻']);
  expect(plain(0)).toEqual(plain(50));
  expect(plain(50).operations.some((op) => op[0] === 'arc')).toBe(false);
});

it('部件引线只在入场时脉冲一次，价格保留两位小数并给原价划线', () => {
  const part = frameRenderer(
    'overlay_part_callout',
    { title: '调焦环', x: 0.6, y: 0.42 },
    1920,
    1080,
  );
  const dots = (frame: number) => part(frame).operations.filter((op) => op[0] === 'arc');
  expect(dots(3)).toHaveLength(3);
  expect(dots(10)[0]?.[3]).toBeGreaterThan(Number(dots(3)[0]?.[3]));
  for (const frame of [12, 30, 60, 99]) expect(dots(frame)).toHaveLength(2);
  const tag = frameRenderer(
    'overlay_price_tag',
    { price: 29.9, originalPrice: 49, accentColor: '#abc' },
    1080,
    1920,
  )(50);
  expect(tag.texts).toEqual(['¥29.90', '¥49']);
  expect(tag.operations.find((op) => op[1] === '¥29.90')?.[5]).toBe('#abc');
  expect(tag.operations.filter((op) => op[0] === 'fillRect')).toHaveLength(2);
});
