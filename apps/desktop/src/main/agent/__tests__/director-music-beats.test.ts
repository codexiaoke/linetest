import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  MAX_BGM_BEATS,
  MAX_BGM_CLIPS,
  VideoToolSchemas,
  type AssetRecord,
} from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../../acp-bridge/compact-tools.js';
import { testFfmpeg } from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import { tone } from '../../__tests__/fixtures/media-fixtures.js';
import { AssetAnalysisService } from '../../domains/media/index.js';
import * as engine from '../../domains/media/engine/index.js';
import { synthesizeBgmPreset } from '../../domains/speech/index.js';
import {
  add,
  clip,
  mockComposition,
  openWork,
  type DirectorWorkFixture,
} from './director-tools-harness.js';

it('大纲只报告已接受的底乐，16 秒短尾奏重置小节，查询起点和片尾按半开区间截取', async () => {
  const f = await openWork();
  expect((await f.outline()).bgmBeats).toBeUndefined();
  const { card } = await f.edit({
    ops: [
      {
        op: 'set_audio',
        bgm: { presetId: 'pulse_investigation', startSec: 1.125, endSec: 18.125 },
        ducking: true,
      },
      { op: 'set_audio', bgm: { presetId: 'ocean_ambience', startSec: 19, endSec: 21 } },
    ],
  });
  expect((await f.outline()).bgmBeats).toBeUndefined();
  await f.review(card.cardId, 'accept');
  const result = await f.call('inspect_work', { includeAssets: false });
  const [pulse, ambience] = result.outline?.bgmBeats ?? [];
  assert(pulse?.status === 'ready');
  expect(pulse).toMatchObject({
    presetId: 'pulse_investigation',
    bpm: 108,
    beatsPerBar: 4,
    repeatEverySec: 16,
    startSec: 1.125,
    endSec: 18.125,
  });
  expect(pulse.beatsSec).toHaveLength(29);
  expect(pulse.beatsSec.slice(0, 3)).toEqual([1.125, 1.681, 2.236]);
  expect(pulse.downbeatsSec?.slice(0, 2)).toEqual([1.125, 3.347]);
  expect(ambience).toMatchObject({ status: 'no_beats', presetId: 'ocean_ambience' });
  expect(ambience).not.toHaveProperty('bpm');
  expect(JSON.stringify(buildCompactMcpToolResult(result).content)).toContain('downbeatsSec');
  const seam = await f.call('inspect_work', { bgmClipId: pulse.clipId, beatFromSec: 16.5 });
  expect(seam.outline?.bgmBeats).toMatchObject([
    { beatsSec: [16.681, 17.125, 17.681], downbeatsSec: [16.681, 17.125] },
  ]);
});

async function registerMusic(f: DirectorWorkFixture) {
  const asset: AssetRecord = {
    id: 'music',
    kind: 'audio',
    sha256: 'a'.repeat(64),
    durationTicks: 6_000_000,
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/track.wav' },
  };
  writeFileSync(join(f.directory, 'assets/track.wav'), tone());
  await f.command({ type: 'register_asset', asset });
  return asset;
}

function mockGrid(asset: AssetRecord, beats: number[]) {
  const read = vi.spyOn(AssetAnalysisService.prototype, 'understanding').mockReturnValue({
    analyzerRevision: 2,
    sha256: asset.sha256,
    kind: 'audio',
    shots: [],
    keyframes: [],
    analyzedAt: '2026-01-01T00:00:00Z',
    transcript: { status: 'not_configured' },
    audio: {
      hasAudio: true,
      bpm: 120,
      beats,
      silences: [],
      integratedLoudnessLufs: -18,
      loudnessRangeLu: 5,
      truePeakDbtp: -2,
    },
  });
  onTestFinished(() => {
    read.mockRestore();
  });
}

it('用户音乐在分析缺失时不推算节拍，实测拍点按取段、起点、速度换算且不猜小节', async () => {
  const f = await openWork();
  const asset = await registerMusic(f);
  const { card } = await f.edit({
    ops: [{ op: 'set_audio', bgm: { assetId: asset.id, startSec: 2.25, endSec: 5 } }],
  });
  await f.review(card.cardId, 'accept');
  const first = (await f.outline()).bgmBeats?.[0];
  assert(first);
  expect(first.status).toBe('analysis_unavailable');
  expect(first).not.toHaveProperty('beatsSec');
  mockGrid(asset, [1200, 33_010, 60_000, 91_755, 120_000, 150_000]);
  const update = await f.edit({
    ops: [{ op: 'update_clip', clipId: first.clipId, inSec: 1, outSec: 2.5, speed: 2 }],
  });
  await f.review(update.card.cardId, 'accept');
  const measured = (await f.outline()).bgmBeats?.[0];
  expect(measured).toMatchObject({ bpm: 240, timingOnly: true, beatsSec: [2.25, 2.515, 2.75] });
  expect(measured).not.toHaveProperty('downbeatsSec');
  expect(measured).not.toHaveProperty('beatsPerBar');
});

it('循环裁切保留入点、累计相位和片尾，超长实测列表与多段底乐均封顶并可续查', async () => {
  const f = await openWork();
  const asset = await registerMusic(f);
  mockGrid(
    asset,
    Array.from({ length: 200 }, (_, i) => i * 30_000),
  );
  const media = { kind: 'media', stream: 'audio', assetId: asset.id };
  await f.command(
    add(
      'audio',
      clip(
        'bgm-phase',
        {
          ...media,
          sourceRange: { startTick: 15_000, endTick: 135_000 },
          playback: { mode: 'play', loop: true, reverse: false, speed: 1 },
          loopOffsetTicks: 30_000,
          loopOffsetCarryTicks: 120_000,
        },
        60_000,
        165_000,
      ),
    ),
  );
  for (let i = 1; i <= MAX_BGM_CLIPS; i++) {
    await f.command(add('audio', clip('bgm-' + i, media, i * 6_000_000, (i + 1) * 6_000_000)));
  }
  const outline = await f.outline();
  expect(outline.bgmBeatsTruncated).toBe(true);
  expect(outline.bgmBeats).toHaveLength(MAX_BGM_CLIPS);
  expect(outline.bgmBeats?.[0]).toMatchObject({ beatsSec: [1.25, 1.75, 2.25], repeatEverySec: 2 });
  const page = outline.bgmBeats?.[1];
  assert(page?.status === 'ready');
  expect(page.truncated).toBe(true);
  expect(page.beatsSec).toHaveLength(MAX_BGM_BEATS);
  expect(JSON.stringify(outline.bgmBeats).length).toBeLessThan(6000);
  const more = await f.call('inspect_work', { bgmClipId: 'bgm-8', beatFromSec: 899 });
  expect(more.outline?.bgmBeats).toMatchObject([{ clipId: 'bgm-8', beatsSec: [899, 899.5] }]);
  expect(
    VideoToolSchemas.inspect_work.output.safeParse({
      outline: { ...outline, bgmBeats: [{ ...page, beatsSec: Array(65).fill(0) }] },
    }).success,
  ).toBe(false);
});

it.skipIf(!testFfmpeg)(
  '视频默认不测拍，点名保留原声的片段时用 FFmpeg 检测并换算成片秒数',
  async () => {
    assert(testFfmpeg);
    const f = await openWork();
    mockComposition();
    const wav = join(f.root, 'track.wav');
    const filePath = join(f.root, 'music.mp4');
    writeFileSync(wav, synthesizeBgmPreset('coastal_breeze').wav);
    execFileSync(testFfmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=96x64:r=10:d=16',
      '-i',
      wav,
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      filePath,
    ]);
    const detect = vi.spyOn(engine, 'detectAudioBeats');
    onTestFinished(() => {
      detect.mockRestore();
    });
    await f.host.dispatch({ type: 'import_asset', filePath });
    const video = f.work().assets[0];
    assert(video);
    await vi.waitFor(
      () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.status).toBe('done'),
      { timeout: 10000 },
    );
    const source = await f.media({ assetId: video.id, includeContactSheet: false });
    expect(source.audio).not.toHaveProperty('beats');
    const { card } = await f.edit({
      ops: [
        {
          op: 'place_media',
          assetId: video.id,
          atSec: 3,
          inSec: 1.25,
          outSec: 3.25,
          keepAudio: true,
        },
      ],
    });
    await f.review(card.cardId, 'accept');
    const clipId = f.work().tracks.find((t) => t.kind === 'main')?.clips[0]?.id;
    assert(clipId);
    expect((await f.outline()).bgmBeats).toBeUndefined();
    expect(detect).not.toHaveBeenCalled();
    const manifest = f.manifest();
    const result = await f.call('inspect_work', { bgmClipId: clipId });
    expect(detect).toHaveBeenCalledTimes(1);
    const grid = result.outline?.bgmBeats?.[0];
    assert(grid?.status === 'ready');
    expect(grid.beatsSec).toHaveLength(4);
    expect(Math.abs((grid.beatsSec[0] ?? 0) - 3.25)).toBeLessThan(0.06);
    expect(f.manifest()).toBe(manifest);
  },
);
