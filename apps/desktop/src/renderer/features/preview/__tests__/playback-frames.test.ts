import { afterEach, expect, it, vi } from 'vitest';
import { AssetCache } from '../../../shared/state';
import { VideoFrames } from '../video-frames';
import { installMockDom, restoreMockDom } from './video-frames-test-helpers';
import { plainVideoRatio } from '../media/plain-video';
import { coversTime } from '../media/playback-frames';
import { makeVideoWorkAndFrame } from './mini-dom-test-helpers';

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
