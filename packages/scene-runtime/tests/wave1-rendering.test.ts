import type { PackWidget, WorkSubtitleStyle } from '@linetest/contracts';
import { expect, it } from 'vitest';
import {
  DEFAULT_SCENE_PACK_REGISTRY,
  evalFrame,
  prepareWorkScenes,
  renderFrameToHtml,
} from '../src/index.js';
import { clip, tall, timelineFor, track, wide, workFor } from './fixtures.js';

it.each<WorkSubtitleStyle>(['bar', 'pill', 'cinema'])(
  '在 %s 字幕中安全合并关键词并独立渲染双语副行',
  async (subtitleStyle) => {
    const voice = clip('voice', {
      kind: 'narration',
      text: '发现 **关键路径** 和日志 <script>&"坏"',
      highlights: ['关键路径', '路径', '日志', '日志', '<script>'],
      secondaryText: 'The **critical path** <img src=x onerror=alert(1)>',
      words: [{ id: 'word', text: '关键路径', startTick: 0, endTick: 120000 }],
    });
    const work = workFor(track('voice', voice));
    work.visualTheme = { ...work.visualTheme, subtitleStyle, subtitleHighlightColor: '#ffd67f' };
    const prepared = await prepareWorkScenes(work, timelineFor(work));
    // 15.77 em 在横屏 16:9（上限 24 em）下保持单屏，验证完整关键词合并、转义与双语副行样式。
    const frame = evalFrame(prepared, 12, wide);
    const element = frame.layers[0]?.elements[0];
    const parts = element?.parts.filter((p) => p.kind === 'text') ?? [];
    expect(parts.filter((p) => p.subtitleHighlight).map((p) => p.text)).toEqual([
      '关键路径',
      '日志',
      '<script>',
      'critical path',
    ]);
    expect(parts.find((p) => p.subtitleLine === 'secondary')?.fontPx).toBeLessThan(
      parts[0]?.fontPx ?? 0,
    );
    const html = renderFrameToHtml(frame);
    expect(html).toContain('fill="#ffd67f"');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&amp;&quot;坏&quot;');
    expect(html).not.toMatch(/<script|<img|\*\*|<foreignObject/);
    expect(html.match(/dominant-baseline="central" text-anchor="middle"/g)).toHaveLength(2);
    if (subtitleStyle === 'cinema') {
      expect(element?.parts.some((p) => p.kind === 'rect')).toBe(false);
      expect(html).toContain('stop-opacity=".52"');
      expect(html).toContain('paint-order="stroke fill"');
      expect(html).toContain('currentColor');
    } else expect(element?.parts[0]?.kind).toBe('rect');
    // 竖屏 9:16（上限 13 em）下自动切为两屏，两屏合集仍完整保留转义与高亮闭合。
    const tallFrames = [evalFrame(prepared, 12, tall), evalFrame(prepared, 100, tall)];
    const tallHtml = tallFrames.map((f) => renderFrameToHtml(f)).join('\n');
    expect(tallHtml).toContain('&lt;script&gt;');
    expect(tallHtml).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(tallHtml).toContain('&amp;&quot;坏&quot;');
    expect(tallHtml).not.toMatch(/<script|<img|\*\*|<foreignObject/);
  },
);

it('影院强调色缺省沿用主题，并按台词实际高度堆叠独立字幕', async () => {
  const work = workFor(
    track(
      'voice',
      clip('voice', {
        kind: 'narration',
        text: '**短句**',
        words: [],
        secondaryText: 'A short phrase',
      }),
    ),
    track('cue', clip('cue', { kind: 'narration', text: '第二条', words: [] })),
  );
  work.visualTheme.subtitleStyle = 'cinema';
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const frame = evalFrame(prepared, 0, tall);
  const first = frame.layers[0]?.elements[0]?.box;
  const second = frame.layers[1]?.elements[0]?.box;
  expect(first?.y).toBeCloseTo((second?.y ?? 0) + (second?.height ?? 0));
  expect(renderFrameToHtml(frame)).toContain(
    `color="${work.visualTheme.accent}" style="filter:drop-shadow`,
  );
});

it.each(['video', 'image'] as const)(
  '竖屏 %s 使用同一源帧做模糊铺底，前景完整清晰居中',
  async (kind) => {
    const subject = clip(
      'media',
      { kind: 'media', assetId: 'video', stream: 'visual' },
      0,
      240000,
      {
        aspectOverrides: { '9:16': { fit: 'blur_background' } },
      },
    );
    const work = workFor(track('main', subject));
    const asset = work.assets[0];
    if (!asset) throw new Error('缺少测试媒体');
    asset.kind = kind;
    const prepared = await prepareWorkScenes(work, timelineFor(work), {
      mediaSources: { video: { widthPx: 1920, heightPx: 1080 } },
    });
    const frame = evalFrame(prepared, 10, tall);
    const media = frame.layers[0]?.media;
    expect(media?.sourceFrame).toBe(kind === 'image' ? 0 : 10);
    expect(media?.imageBox).toEqual({ x: 0, y: 656.25, width: 1080, height: 607.5 });
    expect(media?.backgroundBox.height).toBe(1920);
    const url = 'data:image/png;base64,AAAA';
    const html = renderFrameToHtml(frame, { video: { [media?.sourceFrame ?? 0]: url } });
    expect(html.match(/<image /g)).toHaveLength(2);
    expect(html.split(url)).toHaveLength(3);
    expect(html).toContain('<feGaussianBlur stdDeviation="24"');
    expect(html).toContain('filter:brightness(.62)');
    expect(html).toContain('<image x="0" y="656.25" width="1080" height="607.5"');
    expect(evalFrame(prepared, 10, wide).layers[0]?.media?.fit).toBe('contain');
  },
);

const widget = (
  widgetId: string,
  params: PackWidget['params'] = {},
  packId = 'cosmic_scifi',
): PackWidget => ({ kind: 'pack_widget', id: widgetId, packId, widgetId, params });

async function packScene(...objects: PackWidget[]) {
  const shot = clip('widgets', { kind: 'primitive_scene', objects, actions: [] }, 120000, 360000);
  const work = workFor(track('main', shot));
  return prepareWorkScenes(work, timelineFor(work));
}

it('内置暗夜鎏金四种原语独立抽帧，参数文本和颜色安全，跨帧运动可复现', async () => {
  const prepared = await packScene(
    widget('wire_sphere', { label: '经纬球', sublabel: '投影', colorMode: 'blue', rotSpeed: 0.08 }),
    widget('dial_gauge', { title: '仪表', safeRatio: 0.6, needleAngle: 135, warningText: '阈值' }),
    widget('terrain_peak', { title: '地形', subtitle: '山脊', accentColor: '#35a9bb' }),
    widget('formula_card', {
      eyebrow: '动能',
      formula: 'E < 1/2 mv²',
      caption: '<script>坏</script>',
      accentColor: '" onclick="bad()',
    }),
  );
  const first = evalFrame(prepared, 85, tall);
  const later = evalFrame(prepared, 104, tall);
  expect(evalFrame(prepared, 85, tall)).toEqual(first);
  const elements = first.layers[0]?.elements ?? [];
  expect(elements).toHaveLength(4);
  expect(elements[0]?.parts).not.toEqual(later.layers[0]?.elements[0]?.parts);
  expect(elements[2]?.parts).not.toEqual(later.layers[0]?.elements[2]?.parts);
  const html = renderFrameToHtml(first);
  expect(html.match(/data-pack="cosmic_scifi"/g)).toHaveLength(4);
  for (const label of [
    '经纬球',
    '投影',
    '仪表',
    '75%',
    '阈值',
    '地形',
    '山脊',
    '动能',
    'E &lt; 1/2 mv²',
    '&lt;script&gt;坏&lt;/script&gt;',
    '#7da9ff',
    '#35a9bb',
  ])
    expect(html).toContain(label);
  expect(html).not.toMatch(/<script|onclick=|NaN|Infinity/);
});

it('可以显式传入扩展注册表，未知包和组件报告完整标识', async () => {
  const prepared = await packScene(widget('meter', {}, 'extension'), widget('formula_card'));
  const registry = DEFAULT_SCENE_PACK_REGISTRY.register({
    packId: 'extension',
    widgets: { meter: (_, context) => `<circle cx="${context.frame}" cy="5" r="1"/>` },
  });
  expect(renderFrameToHtml(evalFrame(prepared, 65, wide, {}, {}, registry))).toContain(
    '<circle cx="5" cy="5" r="1"/>',
  );
  expect(() => evalFrame(prepared, 65, wide)).toThrow('extension/meter');
  const unknown = await packScene(widget('toString'));
  expect(() => evalFrame(unknown, 65, wide)).toThrow('cosmic_scifi/toString');
});
