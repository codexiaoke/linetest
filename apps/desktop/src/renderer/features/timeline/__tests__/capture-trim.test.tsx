import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureFixture } from '../../../shared/testing';
import { CaptureBridge, CaptureBridgeContext } from '../../../shared/state';
import { TimelinePanel } from '../TimelinePanel';

it('仅所选录制片段含等待区间时显示裁剪按钮，片段和元素定稿都禁用操作', async () => {
  const { asset, clip, view, events } = captureFixture();
  const bridge = new CaptureBridge({ readCaptureEvents: async () => events }, vi.fn());
  await bridge.readCaptureEvents(asset);
  const draw = (selected: typeof clip | undefined, path = asset.location.path) =>
    renderToStaticMarkup(
      <CaptureBridgeContext.Provider value={bridge}>
        <TimelinePanel
          view={{
            ...view,
            work: { ...view.work, assets: [{ ...asset, location: { kind: 'archived', path } }] },
          }}
          clip={selected}
          tick={0}
          select={vi.fn()}
          seek={vi.fn()}
          send={vi.fn()}
        />
      </CaptureBridgeContext.Provider>,
    );
  expect(draw(clip)).toMatch(/<button (?![^>]*disabled)[^>]*>裁剪等待 \(1\)<\/button>/);
  for (const locks of [
    { locked: true, elementIds: [] },
    { locked: false, elementIds: ['item'] },
  ])
    expect(draw({ ...clip, locks })).toMatch(
      /<button [^>]*disabled=""[^>]*>裁剪等待 \(1\)<\/button>/,
    );
  expect(draw(undefined)).not.toContain('裁剪等待');
  expect(draw(clip, 'assets/ordinary.mp4')).not.toContain('裁剪等待');
  const empty = new CaptureBridge(
    { readCaptureEvents: async () => ({ ...events, idleSpans: [] }) },
    vi.fn(),
  );
  await empty.readCaptureEvents(asset);
  expect(
    renderToStaticMarkup(
      <CaptureBridgeContext.Provider value={empty}>
        <TimelinePanel
          view={view}
          clip={clip}
          tick={0}
          select={vi.fn()}
          seek={vi.fn()}
          send={vi.fn()}
        />
      </CaptureBridgeContext.Provider>,
    ),
  ).not.toContain('裁剪等待');
});

it('时间轴按剪辑堆叠顺序将叠加轨排在主画轨上方，并提供顶部新建叠加轨与底部新建音频轨放置区', () => {
  const { view } = captureFixture();
  const html = renderToStaticMarkup(
    <TimelinePanel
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
  expect(topDrop).toBeGreaterThan(-1);
  expect(topDrop).toBeLessThan(overlayLane);
  expect(overlayLane).toBeLessThan(mainLane);
  expect(mainLane).toBeLessThan(voiceLane);
  expect(voiceLane).toBeLessThan(audioLane);
  expect(audioLane).toBeLessThan(bottomDrop);
});

it('转场徽标跨骑在前后两段交界正中并可交互替换或删除', () => {
  const { view } = captureFixture();
  const first = view.work.tracks[0]?.clips[0];
  if (!first) throw Error('缺少首片段');
  const second = { ...first, id: 'second', range: { startTick: 240000, endTick: 480000 } };
  const html = renderToStaticMarkup(
    <TimelinePanel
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
  expect(html).toContain('data-transition-id="tr-1"');
  expect(html).toContain('data-transition-kind="push"');
  expect(html).toContain('aria-label="转场：推进"');
  expect(html).toContain('<span>推进</span>');
  expect(html).toContain('style="left:40%"');
  expect(html).toContain('data-in-transition="true"');
  expect(html).toContain('data-out-transition="true"');
});
