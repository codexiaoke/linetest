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
      editable
      selected
      select={vi.fn()}
      toggleLock={vi.fn()}
      onContextMenuClip={vi.fn()}
    />,
  );
  expect(html).toContain('title="' + (lost ? '锚点失联' : '挂靠') + ' · 第一句旁白 · 中点"');
  expect(html.includes('<line x1="15.2%"')).toBe(!lost);
  expect(html.includes('x2="15%"')).toBe(!lost);
  for (const text of ['4.0s', '2版', '元素已定稿']) expect(html).toContain(text);
});

it.each([
  [undefined, '0 0 6 20'],
  [{ startTick: 20_000, endTick: 60_000 }, '1 0 2 20'],
  [{ startTick: 80_000, endTick: 100_000 }, '4 0 1 20'],
] as const)('真实峰值保留静音位置，共享原声的旁白按取段绘制（%j）', (sourceRange, viewBox) => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const clip = view.work.tracks[0]?.clips[0],
    timing = view.timeline.clips[0];
  if (!clip || !timing) throw Error('缺少片段');
  const hook = vi
    .spyOn(waveform, 'useClipWaveform')
    .mockReturnValue({ peaks: [0, 0.5, 1], durationSeconds: 2 });
  try {
    const html = renderToStaticMarkup(
      <ClipStrip
        clip={{
          ...clip,
          activeTakeId: 'a',
          takes: [
            {
              id: 'a',
              label: '口播',
              payload: {
                kind: 'narration',
                text: '口播',
                words: [],
                assetId: 'wav',
                sourceRange,
              },
            },
          ],
        }}
        timing={{ ...timing, range: { startTick: 0, endTick: 120_000 } }}
        audioAsset={{
          id: 'wav',
          kind: 'audio',
          sha256: 'a'.repeat(64),
          licenseStatus: 'owned',
          location: { kind: 'archived', path: 'assets/voice.wav' },
          durationTicks: 120_000,
        }}
        duration={600000}
        points={[]}
        trackIndex={0}
        anchorLost={false}
        selected={false}
        editable
        select={vi.fn()}
        toggleLock={vi.fn()}
        onContextMenuClip={vi.fn()}
      />,
    );
    expect(html).toContain('data-waveform=""');
    expect(html).toContain('viewBox="' + viewBox + '"');
    expect(html).toContain('M1 10v0 M3 5v10 M5 0v20');
  } finally {
    hook.mockRestore();
  }
});

it('16 秒底乐循环铺满 30 秒，非循环留出静音尾部', () => {
  const audio = { peaks: [0, 0.25, 0.5, 1], durationSeconds: 16 };
  const range = { startTick: 0, endTick: 30 * 60000 };
  const loop = waveform.waveformWindow({
    waveform: audio,
    range,
    registeredTicks: 16 * 60000,
    loopOffsetTicks: 0,
  });
  expect(loop?.width).toBe('100%');
  expect(loop?.path.match(/v[\d.]+/g)).toEqual([
    'v0',
    'v5',
    'v10',
    'v20',
    'v0',
    'v5',
    'v10',
    'v20',
  ]);
  expect(
    waveform.waveformWindow({ waveform: audio, range, registeredTicks: 16 * 60000 })?.width,
  ).toBe(1600 / 30 + '%');
});

it('裁切后的循环按实际源尾折回，保留拆分前累计的偏移', () => {
  const audio = { peaks: [0, 0.25, 0.5, 1], durationSeconds: 4 };
  const loop = waveform.waveformWindow({
    waveform: audio,
    range: { startTick: 60000, endTick: 300000 },
    sourceRange: { startTick: 60000, endTick: 300000 },
    registeredTicks: 300000,
    loopOffsetTicks: 4 * 60000,
  });
  expect(loop?.path.match(/v[\d.]+/g)).toEqual(['v10', 'v20', 'v5', 'v10']);
});
