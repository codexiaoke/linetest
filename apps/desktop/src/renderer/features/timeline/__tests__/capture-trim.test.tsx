import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureFixture } from '../../../shared/testing';
import { TimelinePanel } from '../TimelinePanel';

it('录制片段不再提供手动裁剪等待', () => {
  const { clip, view } = captureFixture();
  const html = renderToStaticMarkup(
    <TimelinePanel
      audition={new Map()}
      toggleAudition={vi.fn()}
      view={view}
      clip={clip}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={vi.fn()}
    />,
  );
  expect(html).not.toContain('裁剪等待');
});

it('时间轴按剪辑堆叠顺序将叠加轨排在主画轨上方，无新建轨道放置区', () => {
  const { view } = captureFixture();
  const html = renderToStaticMarkup(
    <TimelinePanel
      audition={new Map()}
      toggleAudition={vi.fn()}
      view={view}
      clip={undefined}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={vi.fn()}
    />,
  );
  const topDrop = html.indexOf('data-new-track-drop="overlay"');
  const overlayLane = html.indexOf('data-track="overlay"');
  const mainLane = html.indexOf('data-track="main"');
  const voiceLane = html.indexOf('data-track="voice"');
  const audioLane = html.indexOf('data-track="audio"');
  const bottomDrop = html.indexOf('data-new-track-drop="audio"');
  expect(topDrop).toBe(-1);
  expect(overlayLane).toBeGreaterThan(-1);
  expect(overlayLane).toBeLessThan(mainLane);
  expect(mainLane).toBeLessThan(voiceLane);
  expect(voiceLane).toBeLessThan(audioLane);
  expect(bottomDrop).toBe(-1);
});

it('转场徽标跨骑在前后两段交界正中并仅供查看', () => {
  const { view } = captureFixture();
  const first = view.work.tracks[0]?.clips[0];
  if (!first) throw Error('缺少首片段');
  const second = { ...first, id: 'second', range: { startTick: 240000, endTick: 480000 } };
  const html = renderToStaticMarkup(
    <TimelinePanel
      audition={new Map()}
      toggleAudition={vi.fn()}
      view={{
        ...view,
        work: {
          ...view.work,
          tracks: view.work.tracks.map((t) =>
            t.id === 'main' ? { ...t, clips: [first, second] } : t,
          ),
          transitions: [
            {
              id: 'tr-1',
              kind: 'push',
              fromClipId: first.id,
              toClipId: second.id,
              durationTicks: 30000,
            },
          ],
        },
        timeline: {
          clips: [
            { clipId: first.id, trackId: 'main', range: first.range, startFrame: 0, endFrame: 96 },
            {
              clipId: second.id,
              trackId: 'main',
              range: second.range,
              startFrame: 96,
              endFrame: 192,
            },
          ],
          unresolved: [],
        },
      }}
      clip={undefined}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={vi.fn()}
    />,
  );
  expect(html).not.toContain('点击替换或删除');
  expect(html).not.toMatch(/<button[^>]*data-transition-id/);
  expect(html).toContain('data-transition-id="tr-1"');
  expect(html).toContain('data-transition-kind="push"');
  expect(html).toContain('aria-label="转场：推进"');
  expect(html).toContain('<span>推进</span>');
  expect(html).toContain('style="left:40%"');
  expect(html).toContain('data-in-transition="true"');
  expect(html).toContain('data-out-transition="true"');
});
