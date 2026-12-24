import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssetRecord } from '@linetest/contracts';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { OffscreenVideoDecoder } from '../ingest/video-frame-extractor.js';
import { VideoFrameCache } from '../ingest/video-frame-png.js';

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x07, 0x80, 0x00, 0x00, 0x04, 0x38, 0x08, 0x02, 0x00, 0x00, 0x00,
]);
const PNG_IEND = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** 构造含唯一标签字节的合成 PNG 字节流，便于核对逐帧命中与解析宽高。 */
function fakePng(tag: string): Buffer {
  return Buffer.concat([PNG_HEADER, Buffer.from(tag, 'utf8'), PNG_IEND]);
}

const FAKE_FFMPEG: VerifiedFfmpeg = {
  command: '/fake/ffmpeg',
  env: {},
  source: 'bundled',
};

const FPS = { numerator: 30, denominator: 1 } as const;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function createRegisteredDecoder(
  assetIds: readonly string[],
  onSpawn: (args: string[]) => Buffer,
  options?: { batchSize?: number; cache?: VideoFrameCache },
) {
  const dir = mkdtempSync(join(tmpdir(), 'linetest-vfe-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  const decoder = new OffscreenVideoDecoder({
    ...options,
    runFfmpeg: async (_ffmpeg, args) => onSpawn(args),
  });
  const signal = new AbortController().signal;
  for (const id of assetIds) {
    const rel = `assets/${id}.mp4`;
    writeFileSync(join(dir, rel), `stub-${id}`);
    const asset: AssetRecord = {
      id,
      kind: 'video',
      sha256: 'a'.repeat(64),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: rel },
    };
    await decoder.register(asset, dir, false, signal);
  }
  return { decoder, signal };
}

function parseFfmpegArgs(args: string[]) {
  const fileIndex = args.indexOf('-i') + 1;
  const framesIndex = args.indexOf('-frames:v') + 1;
  const ssIndex = args.indexOf('-ss') + 1;
  const file = args[fileIndex] ?? '';
  const assetId =
    file
      .split('/')
      .at(-1)
      ?.replace(/\.mp4$/, '') ?? '';
  return {
    assetId,
    count: Number(args[framesIndex] ?? '1'),
    seconds: Number(args[ssIndex] ?? '0'),
  };
}

describe('OffscreenVideoDecoder 导出缓存与自适应批解', () => {
  it('8 路视频（4 路连续播放 + 4 路静止定格）同屏导出 48 帧不发生缓存抖动，定格不走批解', async () => {
    const playingIds = ['p1', 'p2', 'p3', 'p4'];
    const stillIds = ['s1', 's2', 's3', 's4'];
    const callsByAsset = new Map<string, number[]>();

    const { decoder, signal } = await createRegisteredDecoder(
      [...playingIds, ...stillIds],
      (args) => {
        const { assetId, count, seconds } = parseFfmpegArgs(args);
        const list = callsByAsset.get(assetId) ?? [];
        list.push(count);
        callsByAsset.set(assetId, list);
        const startFrame = Math.round(seconds * 30);
        return Buffer.concat(
          Array.from({ length: count }, (_, i) => fakePng(`${assetId}#${startFrame + i}`)),
        );
      },
      { batchSize: 16 },
    );

    for (let frame = 0; frame < 48; frame++) {
      for (const id of stillIds) {
        const img = await decoder.decodeFrame({
          assetId: id,
          sourceFrame: 12,
          fps: FPS,
          purpose: 'export',
          signal,
          ffmpeg: FAKE_FFMPEG,
        });
        expect(img).toBeDefined();
      }
      for (const id of playingIds) {
        const img = await decoder.decodeFrame({
          assetId: id,
          sourceFrame: frame,
          fps: FPS,
          purpose: 'export',
          signal,
          ffmpeg: FAKE_FFMPEG,
        });
        expect(img).toBeDefined();
      }
    }

    // 4 路静止定格全程各仅解码 1 次单帧，不触发 16 帧批量抽帧，也不被其他素材顶出缓存。
    for (const id of stillIds) {
      expect(callsByAsset.get(id)).toEqual([1]);
    }
    // 4 路顺序播放：第 0 帧单帧探测，第 1/17/33 帧各一次 16 帧批解（共 4 次，无抖动）。
    for (const id of playingIds) {
      expect(callsByAsset.get(id)).toEqual([1, 16, 16, 16]);
    }
  });

  it('同一视频素材同时含静止缩略图与连续播放流时互不干扰，跨批次无缝续批', async () => {
    const counts: number[] = [];
    const { decoder, signal } = await createRegisteredDecoder(
      ['hero'],
      (args) => {
        const { assetId, count, seconds } = parseFfmpegArgs(args);
        counts.push(count);
        const startFrame = Math.round(seconds * 30);
        return Buffer.concat(
          Array.from({ length: count }, (_, i) => fakePng(`${assetId}#${startFrame + i}`)),
        );
      },
      { batchSize: 16 },
    );

    for (let i = 0; i < 36; i++) {
      await decoder.decodeFrame({
        assetId: 'hero',
        sourceFrame: 5,
        fps: FPS,
        purpose: 'export',
        signal,
        ffmpeg: FAKE_FFMPEG,
      });
      await decoder.decodeFrame({
        assetId: 'hero',
        sourceFrame: 100 + i,
        fps: FPS,
        purpose: 'export',
        signal,
        ffmpeg: FAKE_FFMPEG,
      });
    }

    // 缩略图 5 只解 1 次单帧；主画面 100 单帧探测后，101/117/133 连续走批解。
    expect(counts).toEqual([1, 1, 16, 16, 16]);
  });

  it('字节预算超限时淘汰最冷条目，同时保留当前活跃工作集与热帧', () => {
    const cache = new VideoFrameCache({
      minEntries: 32,
      maxEntries: 64,
      entriesPerVideo: 16,
      maxBytes: 200,
    });
    const payload = 'x'.repeat(30);
    for (let i = 0; i < 20; i++) {
      cache.remember(`v:${i}`, payload, 1);
    }
    // floorEntries = 16；超出 200 字节预算后淘汰至 16 条，而非清空全部缓存。
    expect(cache.size).toBe(16);
    expect(cache.get('v:0', 'v', 0)).toBeUndefined();
    expect(cache.get('v:19', 'v', 19)).toBe(payload);
  });
});
