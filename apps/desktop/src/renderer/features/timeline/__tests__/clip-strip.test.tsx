import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { fixture } from '../../../shared/testing';
import { ClipStrip } from '../ClipStrip';

it.each([false, true])('片段保留时长、候选与定稿信息，仅为有效锚点绘制连线（失联 %s）', (lost) => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const clip = view.work.tracks[0]?.clips[0];
  const timing = view.timeline.clips[0];
  if (!clip || !timing) throw Error('缺少片段');
  const html = renderToStaticMarkup(
    <ClipStrip
      clip={{ ...clip, anchor: { targetClipId: 'voice', cueId: 'mid', offsetTicks: 1200 } }}
      timing={{ ...timing, range: { startTick: 91200, endTick: 331200 } }}
      points={[
        { owner: 'voice', cue: 'mid', trackIndex: 3, label: '第一句旁白 · 中点', tick: 90000 },
      ]}
      trackIndex={1}
      duration={600000}
      anchorLost={lost}
      snapEnabled
      editable
      selected
      select={vi.fn()}
      send={vi.fn()}
    />,
  );
  expect(html).toContain('title="' + (lost ? '锚点失联' : '挂靠') + ' · 第一句旁白 · 中点"');
  expect(html.includes('<line x1="15.2%"')).toBe(!lost);
  expect(html.includes('x2="15%"')).toBe(!lost);
  for (const text of ['4.0s', '2版', '元素已定稿']) expect(html).toContain(text);
});
