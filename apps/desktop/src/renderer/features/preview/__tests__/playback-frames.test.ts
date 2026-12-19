import { afterEach, expect, it, vi } from 'vitest';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { AssetCache } from '../../../shared/state';
import { VideoFrames } from '../video-frames';
import { installMockDom, restoreMockDom } from './video-frames-test-helpers';
import { plainVideoRatio } from '../media/plain-video';
import { coversTime } from '../media/playback-frames';
import { createPreviewWork, makeVideoWorkAndFrame } from './mini-dom-test-helpers';
import { composeRenderedFrame, evaluateInitialFrame } from '../hooks/scene-frame-eval';

it('顺接只在切后关闭视频直通，预览取前镜末帧和正常前进的后镜帧', async () => {
  const { work, timeline, assetId } = await createPreviewWork('transition');
  const track = work.tracks[0];
  const first = track?.clips[0];
  if (!track || !first) throw Error('缺少视频');
  const range = { startTick: 1200000, endTick: 2400000 };
  const second = { ...first, id: 'second', range };
  const transition = {
    id: 'fade',
    kind: 'fade',
    fromClipId: first.id,
    toClipId: second.id,
    durationTicks: 24000,
  } as const;
  const prepared = await prepareWorkScenes(
    {
      ...work,
      tracks: [{ ...track, clips: [first, second] }],
      transitions: [transition],
    },
    {
      ...timeline,
      clips: [
        ...timeline.clips,
        { clipId: second.id, trackId: track.id, range, startFrame: 600, endFrame: 1200 },
      ],
    },
  );
  const viewport = { aspectRatio: '16:9', widthPx: 1920, heightPx: 1080 } as const;
  const at = (frame: number) => {
    const input = { prepared, frame, viewport, clicks: {}, customScenes: {} };
    const initial = evaluateInitialFrame({ ...input, customScenesPending: false });
    const result = composeRenderedFrame({
      ...input,
      initial,
      layouts: undefined,
      mediaSizes: {},
      canvas: undefined,
      surfaceFrames: {},
      mediaFrames: {
        [assetId]: { 599: 'data:image/png;base64,AAAA', 6: 'data:image/png;base64,BBBB' },
      },
    });
    if (!result || 'error' in result) throw Error('缺少预览画面');
    return result;
  };
  expect(plainVideoRatio(at(599).evaluated)).toBe(16 / 9);
  const mid = at(606);
  expect(plainVideoRatio(mid.evaluated)).toBe(0);
  expect(mid.evaluated.layers.map((layer) => layer.media?.sourceFrame)).toEqual([599, 6]);
  expect(mid.svg).toContain('data-source-frame="599"');
  expect(mid.svg).toContain('data-source-frame="6"');
  expect(mid.svg).not.toContain('素材帧待解码');
  expect(plainVideoRatio(at(612).evaluated)).toBe(16 / 9);
  expect(at(612).evaluated.layers[0]?.media?.sourceFrame).toBe(12);
});

it('以样本的真实半开时间段匹配帧，保留可变帧率间隙', () => {
  const sample = { timestamp: 1.5, duration: 0.125 };
  expect([1.49, 1.5, 1.6249, 1.625, 2].map((at) => coversTime(sample, at))).toEqual([
    false,
    true,
    true,
    false,
    false,
  ]);
});

it('仅未变换的单层全画幅视频允许提交解码像素', () => {
  const { evaluated } = makeVideoWorkAndFrame('a', '1'.repeat(64));
  const first = evaluated.layers[0];
  if (!first?.media) throw Error('缺少视频图层');
  const layer = { ...first, wipe: 1 };
  const frame = { ...evaluated, layers: [layer] };
  expect(plainVideoRatio(frame)).toBe(16 / 9);
  expect(plainVideoRatio({ ...frame, layers: [layer, layer] })).toBe(0);
  expect(plainVideoRatio({ ...frame, dipOverlays: [{ color: 'black', opacity: 1 }] })).toBe(0);
  for (const change of [
    { transitionId: 'cross' },
    { rotationDegrees: 90 },
    { opacity: 0.8 },
    { wipe: 0.5 },
    { offsetY: 4 },
    { media: { ...first.media, crop: { ...first.media.crop, width: 0.8 } } },
    { media: { ...first.media, imageBox: { ...first.media.imageBox, x: -5 } } },
  ]) {
    expect(plainVideoRatio({ ...frame, layers: [{ ...layer, ...change }] })).toBe(0);
  }
});

const dispose = vi.fn();
const screen = { width: 1280, height: 720 };
const close = vi.fn(),
  drawWithFit = vi.fn();
vi.mock('mediabunny', () => ({
  Input: class {
    getPrimaryVideoTrack() {
      return { getFirstTimestamp: () => 0, canDecode: () => true };
    }
    dispose = dispose;
  },
  UrlSource: class {},
  MP4: {},
  WEBM: {},
  VideoSampleSink: class {
    async *samples() {
      yield { timestamp: 0, duration: 0.04, close, drawWithFit };
      yield { timestamp: 0.04, duration: 0.04, close, drawWithFit };
      yield { timestamp: 0.2, duration: 0.04, close, drawWithFit };
    }
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  restoreMockDom();
  dispose.mockClear();
  close.mockClear();
  drawWithFit.mockClear();
});

it.each(['暂停', '倒放', '时间戳缺口'])(
  '顺播首帧释放重复解码器，%s 时回到原件精确定位',
  async (mode) => {
    const videos = installMockDom(1920, 1080, 2);
    vi.stubGlobal('VideoDecoder', class {});
    const asset = new AssetCache(vi.fn()).get({
      id: 'v',
      kind: 'video',
      sha256: 'a'.repeat(64),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/01.mp4' },
    });
    const frames = new VideoFrames(asset);
    const signal = new AbortController().signal;
    try {
      frames.setPlaying(16 / 9);
      expect(await frames.frame(0, signal)).toMatchObject({
        canvas: screen,
        widthPx: 1920,
        heightPx: 1080,
      });
      expect(await frames.frame(0.05, signal)).toMatchObject({ canvas: screen });
      expect(drawWithFit).toHaveBeenCalledTimes(2);
      expect(videos[0]?.removedSrc).toBe(true);
      expect(videos[0]?.seeks).toHaveLength(0);
      if (mode === '暂停') frames.setPlaying(0);
      const time = mode === '倒放' ? 0.02 : 0.1;
      expect(await frames.frame(time, signal)).toHaveProperty('image');
      expect(videos[0]?.srcHistory).toHaveLength(2);
      expect(videos[0]?.seeks).toHaveLength(1);
      expect(dispose).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledTimes(mode === '时间戳缺口' ? 3 : 2);
    } finally {
      frames.dispose();
    }
  },
);
