import {
  VideoToolSchemas,
  WorkSubtitleStyleSchema,
  WorkVisualThemeSchema,
  type NarrationPayload,
} from '@linetest/contracts';
import {
  SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS,
  computeSubtitleOccupiedBounds,
  evalFrame,
  prepareWorkScenes,
  renderFrameToHtml,
} from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import { fixture } from '../../../shared/testing';
import { DIRECTOR_STYLE_PRESETS } from '../composer/director-presets';

const portrait = { widthPx: 1080, heightPx: 1920, aspectRatio: '9:16' } as const;
const landscape = { widthPx: 1920, heightPx: 1080, aspectRatio: '16:9' } as const;
const font = 1080 * 0.052;

async function prepareSpeech(payload: NarrationPayload, subtitleHighlightColor?: string) {
  const { view } = fixture('base');
  if (view.status !== 'base') throw Error('缺少作品');
  const voice = view.work.tracks.find((track) => track.kind === 'voice');
  const clip = view.work.tracks[0]?.clips[0];
  const timing = view.timeline.clips[0];
  if (!voice || !clip || !timing) throw Error('缺少测试轨道');
  const subtitleStyle = DIRECTOR_STYLE_PRESETS.find(
    (style) => style.label === '口播干货',
  )?.subtitleStyle;
  const style = { op: 'set_style', visualTheme: { subtitleStyle } };
  expect(VideoToolSchemas.edit_timeline.input.parse({ ops: [style] })).toMatchObject({
    ops: [style],
  });
  const visualTheme = WorkVisualThemeSchema.parse({
    ...view.work.visualTheme,
    subtitleStyle,
    subtitleHighlightColor,
  });
  const speech = { ...clip, takes: [{ id: clip.activeTakeId, label: '口播', payload }] };
  return prepareWorkScenes(
    {
      ...view.work,
      visualTheme,
      fps: { numerator: 30, denominator: 1 },
      tracks: [{ ...voice, clips: [speech] }],
    },
    { clips: [{ ...timing, trackId: voice.id, endFrame: 120 }], unresolved: [] },
  );
}

it('口播粗字从风格契约到预览均无底板，按词戳切换颜色，回跳同帧的 SVG 完全一致', async () => {
  expect(WorkSubtitleStyleSchema.parse('kinetic_bold')).toBe('kinetic_bold');
  const prepared = await prepareSpeech(
    {
      kind: 'narration',
      text: '**先看**结果',
      highlights: ['结果'],
      words: [
        { id: 'a', text: '先看', startTick: 0, endTick: 60000 },
        { id: 'b', text: '结果', startTick: 60000, endTick: 120000 },
      ],
    },
    '#ffd67f',
  );
  const frame = evalFrame(prepared, 30, portrait);
  const subtitle = frame.layers[0]?.elements[0];
  expect(subtitle?.subtitleStyle).toBe('kinetic_bold');
  expect(subtitle?.height).toBeCloseTo(
    computeSubtitleOccupiedBounds(portrait, { subtitleStyle: 'kinetic_bold', mainLines: 1 })
      .heightPx,
  );
  expect(subtitle?.parts).toMatchObject([
    { kind: 'text', text: '先看', colorHex: '#ffffff', fontWeight: 800, fontPx: font },
    { kind: 'text', text: '结果', colorHex: '#ffd67f', fontWeight: 800 },
  ]);
  const html = renderFrameToHtml(frame);
  expect(html).toMatch(/<svg data-element-id="intro"[^>]*><text /);
  expect(html).toContain('font-weight="800"');
  expect(html).toContain(
    `stroke="#080b12" stroke-width="${font * 0.125}" stroke-linejoin="round" paint-order="stroke fill"`,
  );
  expect(html).toContain('filter:drop-shadow');
  expect(html).toContain('<tspan fill="#ffd67f">结果</tspan>');
  const render = (index: number) => renderFrameToHtml(evalFrame(prepared, index, portrait));
  expect(render(60)).not.toContain('#ffd67f');
  expect(render(29)).toContain(
    '<tspan fill="#ffd67f">先看</tspan><tspan fill="#ffffff">结果</tspan>',
  );
  expect(render(30)).toBe(html);
});

it('分屏后按原词戳点亮重复词，忽略识别结果中行首多余空格', async () => {
  const prepared = await prepareSpeech({
    kind: 'narration',
    text: '先把这一段的证据讲清楚。再看，再看结果。',
    words: [
      { id: 'a', text: '先把这一段的证据讲清楚', startTick: 0, endTick: 110000 },
      { id: 'b', text: ' 再看', startTick: 120000, endTick: 150000 },
      { id: 'c', text: '再看', startTick: 150000, endTick: 180000 },
      { id: 'd', text: '结果', startTick: 180000, endTick: 240000 },
    ],
  });
  const frame = evalFrame(prepared, 75, portrait);
  const parts = frame.layers[0]?.elements[0]?.parts.filter((part) => part.kind === 'text') ?? [];
  expect(parts.map((part) => part.text).join('')).toBe('再看，再看结果。');
  expect(parts.filter((part) => part.text === '再看').map((part) => part.colorHex)).toEqual([
    '#ffffff',
    prepared.theme.accent,
  ]);
});

it.each([portrait, landscape])(
  '无词戳时保留两种静态高亮，$aspectRatio 双语实测高度与模板预留一致',
  async (view) => {
    const prepared = await prepareSpeech({
      kind: 'narration',
      text: '先看**证据**\n再看结论',
      highlights: ['结论'],
      words: [],
      secondaryText: 'Check the facts',
    });
    const subtitle = evalFrame(prepared, 0, view).layers[0]?.elements[0];
    const parts = subtitle?.parts.filter((part) => part.kind === 'text') ?? [];
    expect(
      parts.filter((part) => part.subtitleHighlight).map((part) => [part.text, part.colorHex]),
    ).toEqual([
      ['证据', prepared.theme.accent],
      ['结论', prepared.theme.accent],
    ]);
    expect(parts.at(-1)?.fontPx).toBeCloseTo(50 * 0.68);
    const bounds = computeSubtitleOccupiedBounds(view, {
      subtitleStyle: 'kinetic_bold',
      secondaryLines: 1,
    });
    expect(subtitle?.box.y).toBeCloseTo(bounds.topPx);
    expect(subtitle?.height).toBeCloseTo(bounds.heightPx);
    const main = computeSubtitleOccupiedBounds(view, { subtitleStyle: 'kinetic_bold' });
    expect(main.heightPx).toBeCloseTo(50 * (1.5 + 1.28));
    expect(SUBTITLE_OCCUPIED_BOTTOM_RESERVE_RATIOS[view.aspectRatio]).toBeGreaterThanOrEqual(
      main.bottomReserveRatio,
    );
  },
);
