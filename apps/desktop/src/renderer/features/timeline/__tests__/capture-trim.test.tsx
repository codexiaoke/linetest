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

it('空叠加轨与空提示轨默认隐藏；有内容时按剪辑堆叠顺序排布并保留顶/底新建轨道区', () => {
  const { view } = captureFixture();
  const emptyOptionalHtml = renderToStaticMarkup(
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
  expect(emptyOptionalHtml).not.toContain('data-track="overlay"');
  expect(emptyOptionalHtml).not.toContain('data-track="cue"');
  expect(emptyOptionalHtml).toContain('data-track="main"');
  expect(emptyOptionalHtml).toContain('data-track="voice"');
  expect(emptyOptionalHtml).toContain('data-track="audio"');

  const sample = view.work.tracks[0]?.clips[0];
  if (!sample) throw Error('缺少首片段');
  const overlayClip = { ...sample, id: 'ov-1' };
  const cueClip = { ...sample, id: 'cue-1' };
  const populatedView = {
    ...view,
    work: {
      ...view.work,
      tracks: view.work.tracks.map((t) =>
        t.id === 'overlay'
          ? { ...t, clips: [overlayClip] }
          : t.id === 'cue'
            ? { ...t, clips: [cueClip] }
            : t,
      ),
    },
    timeline: {
      ...view.timeline,
      clips: [
        ...view.timeline.clips,
        {
          clipId: overlayClip.id,
          trackId: 'overlay',
          range: overlayClip.range,
          startFrame: 0,
          endFrame: 96,
        },
        {
          clipId: cueClip.id,
          trackId: 'cue',
          range: cueClip.range,
          startFrame: 0,
          endFrame: 96,
        },
      ],
    },
  };
  const html = renderToStaticMarkup(
    <TimelinePanel
      audition={new Map()}
      toggleAudition={vi.fn()}
      view={populatedView}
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
  const cueLane = html.indexOf('data-track="cue"');
  const voiceLane = html.indexOf('data-track="voice"');
  const audioLane = html.indexOf('data-track="audio"');
  const bottomDrop = html.indexOf('data-new-track-drop="audio"');
  expect(topDrop).toBeGreaterThan(-1);
  expect(topDrop).toBeLessThan(overlayLane);
  expect(overlayLane).toBeLessThan(mainLane);
  expect(mainLane).toBeLessThan(cueLane);
  expect(cueLane).toBeLessThan(voiceLane);
  expect(voiceLane).toBeLessThan(audioLane);
  expect(audioLane).toBeLessThan(bottomDrop);
});

it('转场徽标跨骑在前后两段交界正中并支持点击试看与右键替换删除', () => {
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
  expect(html).toContain('右键可替换或删除');
  expect(html).toMatch(/<button[^>]*data-transition-id="tr-1"/);
  expect(html).toContain('data-transition-kind="push"');
  expect(html).toContain('aria-label="转场：推进"');
  expect(html).toContain('<span>推进</span>');
  expect(html).toContain('style="left:40%"');
  expect(html).toContain('data-in-transition="true"');
  expect(html).toContain('data-out-transition="true"');
});
