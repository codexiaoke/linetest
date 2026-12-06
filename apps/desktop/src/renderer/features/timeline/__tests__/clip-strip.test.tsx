import * as waveform from '../useClipWaveform';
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

it('真实峰值绘制在片段背景，静音位置保留零振幅', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const clip = view.work.tracks[0]?.clips[0],
    timing = view.timeline.clips[0];
  if (!clip || !timing) throw Error('缺少片段');
  const hook = vi.spyOn(waveform, 'useClipWaveform').mockReturnValue([0, 0.5, 1]);
  try {
    const html = renderToStaticMarkup(
      <ClipStrip
        clip={clip}
        timing={timing}
        duration={600000}
        points={[]}
        trackIndex={0}
        snapEnabled={false}
        anchorLost={false}
        selected={false}
        editable
        select={vi.fn()}
        send={vi.fn()}
      />,
    );
    expect(html).toContain('data-waveform=""');
    expect(html).toContain('M1 10v0 M3 5v10 M5 0v20');
  } finally {
    hook.mockRestore();
  }
});
