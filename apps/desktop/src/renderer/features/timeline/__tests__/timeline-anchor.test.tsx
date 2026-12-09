import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ClipSchema } from '@linetest/contracts';
import type { ClipView, Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import { TimelinePanel } from '../TimelinePanel';

function withNarrationVoice() {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const mainTrack = view.work.tracks.find((t) => t.kind === 'main');
  const mainClip = mainTrack?.clips[0];
  if (!mainClip) throw Error('缺少主画片段');

  const voiceClip: ClipView = ClipSchema.parse({
    id: 'voice-line-1',
    title: '芯片在等什么',
    range: { startTick: 0, endTick: 180000 },
    activeTakeId: 'vt1',
    takes: [
      {
        id: 'vt1',
        label: '默认',
        payload: {
          kind: 'narration',
          text: '模型，数据。',
          words: [
            { id: 'w-model', text: '模型', startTick: 0, endTick: 30000 },
            { id: 'w-comma', text: '，', startTick: 30000, endTick: 36000 },
            { id: 'w-data', text: '数据', startTick: 36000, endTick: 66000 },
          ],
        },
      },
    ],
  });

  const tracks = view.work.tracks.map((track) =>
    track.kind === 'voice' ? { ...track, clips: [voiceClip] } : track,
  );
  return { view: { ...view, work: { ...view.work, tracks } }, mainClip, voiceClip };
}

it('顶栏以紧凑「对齐台词」浮层替代扁平词锚点下拉框，并在已锚定时回显关键词', () => {
  const { view, mainClip, voiceClip } = withNarrationVoice();
  const send = vi.fn<Send>();

  const unboundHtml = renderToStaticMarkup(
    <TimelinePanel
      view={view}
      clip={mainClip}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={send}
    />,
  );
  expect(unboundHtml).toContain('aria-label="对齐台词"');
  expect(unboundHtml).toContain('对齐台词');
  expect(unboundHtml).not.toContain('aria-label="词锚点"');
  expect(unboundHtml).not.toContain('>挂靠</button>');

  const anchoredClip: ClipView = {
    ...mainClip,
    anchor: { targetClipId: voiceClip.id, cueId: 'w-model', offsetTicks: 0 },
  };
  const boundHtml = renderToStaticMarkup(
    <TimelinePanel
      view={view}
      clip={anchoredClip}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={send}
    />,
  );
  expect(boundHtml).toContain('aria-label="对齐台词：模型"');
  expect(boundHtml).toContain('对齐 · 模型');

  // 选中唯一旁白片段本身且无其他锚点时，不显示多余的「对齐台词」按钮。
  const selfVoiceHtml = renderToStaticMarkup(
    <TimelinePanel
      view={view}
      clip={voiceClip}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={send}
    />,
  );
  expect(selfVoiceHtml).not.toContain('aria-label="对齐台词');
});
