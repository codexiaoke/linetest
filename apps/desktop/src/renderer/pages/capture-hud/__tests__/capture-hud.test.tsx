import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { CaptureState } from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import { CaptureHudPage } from '../CaptureHudPage';

const target = { windowTitle: '合成窗口', windowId: 27, autoCursor: true, autoZoom: false };
function render(capture: CaptureState, tick = 4200) {
  const snapshot = fixture('base'),
    view = snapshot.view;
  if (view.status === 'empty') throw Error('缺少作品');
  const clip = view.work.tracks[0]?.clips[0];
  if (!clip) throw Error('缺少片段');
  const work = {
    ...view.work,
    tracks: [
      { kind: 'voice', id: 'voice', title: '旁白', clips: [{ ...clip, activeTakeId: 'take-b' }] },
    ] as const,
  };
  return renderToStaticMarkup(
    <CaptureHudPage
      snapshot={{ ...snapshot, capture, view: { ...view, work }, captureInsertAtTick: tick }}
      send={vi.fn()}
    />,
  );
}
it('倒计时显示剩余秒数、目标和取消，首帧前不显示完成按钮', () => {
  const html = render({ status: 'countdown', remainingSeconds: 2, ...target });
  for (const text of ['>2<', '合成窗口', '取消', '备用旁白']) expect(html).toContain(text);
  expect(html).not.toContain('完成录制');
  expect(render({ status: 'idle' })).toBe('');
});
it('录制显示计时、当前句、折叠开关与三个操作，只在旁白区间内提词', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(77000);
    const state = { status: 'recording', startedAtMs: 12000, ...target } as const;
    const html = render(state);
    for (const text of [
      'REC',
      '01:05',
      '合成窗口',
      '备用旁白',
      '收起提词',
      '完成录制',
      '重拍',
      '取消',
      '⌘⇧.',
      '⌘⇧R',
      '⌘⇧Esc',
    ])
      expect(html).toContain(text);
    expect(render(state, 240000)).not.toContain('备用旁白');
  } finally {
    vi.useRealTimers();
  }
});
