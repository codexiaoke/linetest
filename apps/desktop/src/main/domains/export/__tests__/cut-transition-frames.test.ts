import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { composeFrame } from '@linetest/scene-runtime';
import { afterEach, expect, it } from 'vitest';
import { testFfmpeg } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { coreDomain } from '../../../infra/ports.js';
import { planCutExport } from '../cut-export.js';
import { runExportPreflight } from '../export-preflight.js';
import { prepareOffscreenFrames } from '../offscreen-renderer.js';
import { clip, createTempTracker, png, preset, staticScene } from './export-test-helpers.js';

const tracker = createTempTracker('lt-cut-frames-');
afterEach(() => tracker.cleanup());

function transitionCut(first: unknown, cutTick = 60000) {
  const directory = tracker.temporary();
  mkdirSync(join(directory, 'assets'));
  const work = coreDomain.create('精华版只取转场', '16:9');
  work.fps = { numerator: 30, denominator: 1 };
  work.tracks[0]?.clips.push(
    clip('a', first, 0, cutTick),
    clip('b', staticScene, cutTick, cutTick + 60000),
  );
  work.transitions.push({
    id: 't',
    kind: 'fade',
    fromClipId: 'a',
    toClipId: 'b',
    durationTicks: 24000,
  });
  const selected = {
    id: 'cut',
    title: '接缝',
    segments: [{ startTick: cutTick, endTick: cutTick + 24000 }],
  };
  const cut = planCutExport(selected, work.fps);
  return { work, directory, selected, cut, signal: new AbortController().signal };
}

async function videoCut(rate: number, mode: 'play' | 'reverse' | 'loop') {
  const { work, directory, cut, signal } = transitionCut(
    {
      kind: 'media',
      assetId: 'v',
      playback: { mode: 'play', speed: 1, reverse: mode === 'reverse', loop: mode === 'loop' },
      ...(mode === 'play' ? { sourceRange: { startTick: 0, endTick: 60000 } } : {}),
    },
    mode === 'loop' ? 180000 : 60000,
  );
  const ffmpeg = await findVerifiedFfmpeg(testFfmpeg, signal);
  if (!ffmpeg) throw Error('缺少验证过的 FFmpeg');
  const path = 'assets/video.mp4';
  const file = join(directory, path);
  // 两秒原片只有选段出点前的帧为白，越过出点或提前取帧都会得到黑色。
  execFileSync(ffmpeg.command, [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `nullsrc=s=64x64:r=${rate}:d=2,geq=lum='if(eq(N,${rate - 1}),235,16)':cb=128:cr=128`,
    '-c:v',
    'mpeg4',
    file,
  ]);
  work.assets.push({
    id: 'v',
    kind: 'video',
    durationTicks: 120000,
    licenseStatus: 'owned',
    location: { kind: 'archived', path },
    sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
  });
  const prepare = () => prepareOffscreenFrames(work, preset, signal, { directory, cut, ffmpeg });
  return { ffmpeg, prepare, frameIndex: cut.sourceFrame(0) };
}

it.skipIf(!testFfmpeg).each([60, 120])(
  '30 fps 作品审片与导出均解码 %i fps 原片出点前的白帧',
  async (rate) => {
    const { ffmpeg, prepare, frameIndex } = await videoCut(rate, 'play');
    for (const purpose of ['inspect', 'export'] as const) {
      const frames = await prepare();
      const first = await frames.at(frameIndex, purpose);
      const data = /data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(first.html)?.[1];
      if (!data) throw Error('没有取到视频帧');
      const pixels = execFileSync(
        ffmpeg.command,
        ['-loglevel', 'error', '-i', 'pipe:0', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
        { input: Buffer.from(data, 'base64') },
      );
      expect.soft(pixels[0]).toBeGreaterThan(245);
      expect
        .soft(first.frame.layers[0]?.media)
        .toMatchObject({ sourceTick: 59999, sourceFrame: rate - 1 });
      await frames.at(29, purpose);
      const replay = await frames.at(36, purpose);
      expect(replay.frame.layers[0]?.media).toEqual(first.frame.layers[0]?.media);
      expect(replay.html).toContain(data);
    }
  },
);

it.skipIf(!testFfmpeg).each([
  { mode: 'reverse', frame: 30, sourceFrame: 30 },
  { mode: 'loop', frame: 90, sourceFrame: 29 },
] as const)(
  '$mode 首次从 F$frame 导出，源帧与先访问 F0 一致',
  async ({ mode, frame, sourceFrame }) => {
    const { prepare, frameIndex } = await videoCut(30, mode);
    expect(frameIndex).toBe(frame);
    const fresh = await prepare();
    const warmed = await prepare();
    await warmed.at(0, 'inspect');
    const expected = await warmed.at(frame, 'export');
    expect(expected.frame.layers[0]?.media?.sourceFrame).toBe(sourceFrame);
    expect(await fresh.at(frame, 'export')).toEqual(expected);
    await fresh.at(frame + 6, 'inspect');
    expect(await fresh.at(frame, 'export')).toEqual(expected);
  },
);

it.each(['html', 'svg'])(
  '精华版从切点开始，预检和离屏导出都包含延续播放的 %s 的内嵌图片',
  async (runtime) => {
    const path = 'scenes/a.ts';
    const { work, directory, cut, selected, signal } = transitionCut({
      kind: 'custom_scene',
      runtime,
      path,
      props: { image: 'img' },
    });
    mkdirSync(join(directory, 'scenes'));
    const markup =
      runtime === 'html'
        ? `html: '<img src="lt-asset://img"/>'`
        : `svg: '<image href="' + ctx.asset(ctx.props.image) + '" width="32" height="32"/>'`;
    writeFileSync(
      join(directory, path),
      `export function renderFrame(ctx) { return { ${markup} }; }`,
    );
    const image = 'assets/img.png';
    writeFileSync(join(directory, image), png);
    work.assets.push({
      id: 'img',
      kind: 'image',
      licenseStatus: 'owned',
      location: { kind: 'archived', path: image },
      sha256: createHash('sha256').update(png).digest('hex'),
    });
    const preflight = () => runExportPreflight(work, directory, { cut: selected });
    expect((await preflight()).ok).toBe(true);
    const frames = await prepareOffscreenFrames(work, preset, signal, { directory, cut });
    const result = await frames.at(cut.sourceFrame(0), 'export');
    expect(result.html).toContain('data:image/png;base64,' + png.toString('base64'));
    rmSync(join(directory, image));
    // 即使抽样帧没有读取这段视频，动态标记仍可能在选段中途引用它。
    work.assets.push({
      id: 'extra',
      kind: 'video',
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/extra.mp4' },
      sha256: 'a'.repeat(64),
    });
    expect(await preflight()).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          category: 'missing_asset',
          targetId: 'img',
          message: expect.stringContaining('img.png'),
        }),
        expect.objectContaining({
          category: 'missing_asset',
          targetId: 'extra',
          message: expect.stringContaining('extra.mp4'),
        }),
      ]),
    });
    expect(
      (
        await runExportPreflight(work, directory, {
          cut: { ...selected, segments: [{ startTick: 84000, endTick: 120000 }] },
        })
      ).ok,
    ).toBe(true);
  },
);

it.each(['html', 'svg'])('%s 选段直出、抽帧与预览在转场内使用同一原片时钟', async (runtime) => {
  const path = 'scenes/a.ts';
  const { work, directory, cut, signal } = transitionCut({
    kind: 'custom_scene',
    runtime,
    path,
    props: {},
  });
  const tag = runtime === 'html' ? 'div' : 'text';
  const source = `export function renderFrame(ctx) {
    const clock = [ctx.localFrame, ctx.timeSec, ctx.progress, ctx.totalFrames].join('/');
    return { ${runtime}: '<${tag}>' + clock + '</${tag}>' };
  }`;
  mkdirSync(join(directory, 'scenes'));
  writeFileSync(join(directory, path), source);
  const frames = await prepareOffscreenFrames(work, preset, signal, { directory, cut });
  for (const index of [6, 0, 11, 6]) {
    const frameIndex = cut.sourceFrame(index);
    const preview = composeFrame({
      prepared: frames.prepared,
      frameIndex,
      viewport: preset,
      customScenes: { [path]: source },
      normalizeTimeMetadata: true,
    });
    const exported = await frames.at(frameIndex, 'export');
    expect(exported.html).toContain(`${frameIndex}/${frameIndex / 30}/1/30`);
    expect(exported).toStrictEqual(preview);
    expect((await frames.at(frameIndex, 'inspect')).html).toBe(exported.html);
  }
});

it('前镜越界时只回退该层，抽帧向导演报告转场阶段和片段', async () => {
  const path = 'scenes/a.ts';
  const { work, directory, cut, signal } = transitionCut({
    kind: 'custom_scene',
    runtime: 'svg',
    path,
    props: {},
  });
  mkdirSync(join(directory, 'scenes'));
  writeFileSync(
    join(directory, path),
    `export function renderFrame(ctx) {
    if (ctx.localFrame >= ctx.totalFrames) throw Error('越界');
    return '<text>frame-' + ctx.localFrame + '</text>';
  }`,
  );
  const frames = await prepareOffscreenFrames(work, preset, signal, { directory, cut });
  const result = await frames.at(36, 'inspect');
  expect(result.html).toContain('frame-29');
  expect(result.frame.layers.map((l) => l.clipId)).toEqual(['a', 'b']);
  expect(result.issues).toContainEqual({
    kind: 'transition_fallback',
    elementIds: ['a'],
    message: expect.stringContaining('转场延续阶段（第 36 帧）'),
  });
  expect((await frames.at(36, 'export')).html).toEqual(result.html);
});
