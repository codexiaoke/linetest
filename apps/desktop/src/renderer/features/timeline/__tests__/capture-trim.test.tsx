import { transitionWindow } from '@linetest/scene-runtime';
import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureFixture } from '../../../shared/testing';
import { TimelinePanel } from '../TimelinePanel';
import { transitionPreview } from '../model/timeline-seam';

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

it('转场徽标保留在接缝，色带从后镜起点覆盖实际窗口', () => {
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
  expect(html).toContain('style="left:40%;width:5%"');
  expect(html).toContain('data-in-transition="true"');
  expect(html).toContain('data-out-transition="true"');
});

it('试看围绕顺接窗口中点，长转场不截尾，硬切仍围绕切点', () => {
  const from = {
    clipId: 'a',
    trackId: 'main',
    startFrame: 0,
    endFrame: 120,
    range: { startTick: 0, endTick: 240000 },
  };
  const to = {
    clipId: 'b',
    trackId: 'main',
    startFrame: 120,
    endFrame: 240,
    range: { startTick: 240000, endTick: 480000 },
  };
  const transition = {
    id: 't',
    fromClipId: 'a',
    toClipId: 'b',
    kind: 'push',
    durationTicks: 24000,
  } as const;
  const view = { fps: { numerator: 30, denominator: 1 }, span: 480000 };
  expect(transitionPreview(transition, from, to, view)).toMatchObject({
    startFrame: 108,
    endFrame: 144,
    window: { startTick: 240000, endTick: 264000 },
  });
  expect(transitionPreview({ ...transition, durationTicks: 120000 }, from, to, view)).toMatchObject(
    {
      startFrame: 120,
      endFrame: 180,
    },
  );
  expect(transitionPreview({ ...transition, kind: 'cut' }, from, to, view)).toMatchObject({
    startFrame: 102,
    endFrame: 138,
    window: undefined,
  });
});

it('短后镜的色带与成片窗口一致', () => {
  const from = {
    clipId: 'a',
    trackId: 'main',
    startFrame: 0,
    endFrame: 30,
    range: { startTick: 0, endTick: 60000 },
  };
  const to = {
    clipId: 'b',
    trackId: 'main',
    startFrame: 30,
    endFrame: 38,
    range: { startTick: 60000, endTick: 76000 },
  };
  const spec = {
    id: 't',
    fromClipId: 'a',
    toClipId: 'b',
    kind: 'push',
    durationTicks: 24000,
  } as const;
  const view = { fps: { numerator: 30, denominator: 1 }, span: 76000 };
  const { window } = transitionPreview(spec, from, to, view);
  expect.soft(window).toEqual({ startTick: 60000, endTick: 74000 });
  expect(window).toEqual(transitionWindow(spec, from, to, view.fps));
  expect(
    transitionPreview(
      spec,
      from,
      { ...to, endFrame: 31, range: { startTick: 60000, endTick: 62000 } },
      view,
    ).window,
  ).toBeUndefined();
});
