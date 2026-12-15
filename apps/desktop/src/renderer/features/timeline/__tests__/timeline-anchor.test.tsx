import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ClipSchema } from '@linetest/contracts';
import type { ClipView, Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import { TimelinePanel } from '../TimelinePanel';

it('时间轴顶栏保持简洁，不展示易误触发片段跳转的词锚点/对齐台词按钮', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const mainClip = view.work.tracks.find((t) => t.kind === 'main')?.clips[0];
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
            { id: 'w-data', text: '数据', startTick: 36000, endTick: 66000 },
          ],
        },
      },
    ],
  });

  const tracks = view.work.tracks.map((track) =>
    track.kind === 'voice' ? { ...track, clips: [voiceClip] } : track,
  );
  const html = renderToStaticMarkup(
    <TimelinePanel
      audition={new Map()}
      toggleAudition={vi.fn()}
      view={{ ...view, work: { ...view.work, tracks } }}
      clip={mainClip}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={vi.fn<Send>()}
    />,
  );
  expect(html).not.toContain('对齐台词');
  expect(html).not.toContain('aria-label="词锚点"');
  expect(html).not.toContain('>挂靠</button>');
  expect(html).toContain('aria-label="采用候选"');
  expect(html).toContain('v1 · 候选 A');
});
