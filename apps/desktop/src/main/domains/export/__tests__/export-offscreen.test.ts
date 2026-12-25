import '../../../__tests__/fixtures/node-executable.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AppConfigSchema, WorkDocumentSchema } from '@linetest/contracts';
import { normalizeMixedAudio } from '../../../../offscreen/audio-loudness.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { coreDomain } from '../../../infra/ports.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { exportWorkToMp4, verifyFfmpegLicenseBanner } from '../media-exporter.js';
import {
  adaptHostExportWork,
  banner,
  clip,
  createTempTracker,
  fakeFfmpeg,
  makeWork,
  png,
  preset,
  staticScene,
  webCodecsRasterizer,
} from './export-test-helpers.js';

const tracker = createTempTracker();
const temporary = () => tracker.temporary();

afterEach(() => {
  vi.unstubAllEnvs();
  tracker.cleanup();
});

it('许可证门禁仅放行可辨认的 LGPL 配置', () => {
  expect(() => verifyFfmpegLicenseBanner(banner)).not.toThrow();
  for (const flag of ['--enable-gpl', '--enable-nonfree']) {
    expect(() => verifyFfmpegLicenseBanner(banner + ' ' + flag)).toThrow('许可证不合规');
  }
  expect(() => verifyFfmpegLicenseBanner('ffmpeg version unknown')).toThrow('无法确认');
});

async function startExport(root: string, cancel: boolean) {
  const directory = join(root, 'work');
  const path = join(directory, 'exports/cancel.mp4');
  makeWork(directory);
  const capture = vi.fn(async (html: string) => {
    expect(html).toContain('<svg');
    return png;
  });
  const dispose = vi.fn();
  const ffmpegPath = fakeFfmpeg(root, cancel);
  const progress: number[] = [];
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    exportWork: adaptHostExportWork({
      ffmpegPath,
      rasterizer: () => ({ capture, dispose }),
      onProgress: (fraction) => progress.push(fraction),
    }),
  });
  try {
    await host.dispatch({ type: 'open_work', directory });
    await host.dispatch({ type: 'start_export', preset, ...(cancel ? { outputPath: path } : {}) });
    return { host, capture, dispose, progress, directory, path };
  } catch (error) {
    await host.close();
    throw error;
  }
}

it('start_export 以预设的分数帧率写全四帧，静止图层只捕获两次，按解析后的起点和增益混音', async () => {
  const root = temporary();
  const { host, directory, progress, capture, dispose } = await startExport(root, false);
  try {
    // 全量门禁并发时导出作业可能超过默认 1 秒，显式放宽等待上限。
    await vi.waitFor(
      () => expect(host.getSnapshot().jobs[0]?.state).toMatchObject({ status: 'completed' }),
      { timeout: 10_000 },
    );
    const state = host.getSnapshot().jobs[0]?.state;
    if (state?.status !== 'completed' || !state.outputPath) throw new Error('缺少成片');
    expect(existsSync(join(root, 'version'))).toBe(true);
    expect(progress).toEqual([0.25, 0.5, 0.75, 1]);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture.mock.calls[1]?.[0]).toContain('入场');
    const result = JSON.parse(readFileSync(state.outputPath, 'utf8')) as {
      frames: number;
      args: string[];
    };
    expect(result.frames).toBe(4);
    expect(result.args).toContain('24000/1001');
    expect(result.args).toContain('mpeg4');
    expect(result.args).toContain(join(directory, 'assets/tone.wav'));
    const filter = result.args[result.args.indexOf('-filter_complex') + 1];
    expect(filter).toContain(`*if(gte(t,0)*lt(t,${2503 / 60_000}),${10 ** (-6 / 20)}*min(1,1),1)`);
    expect(filter).toContain('adelay=4004S:all=1');
    expect(filter?.match(/aformat=channel_layouts=stereo/g)).toHaveLength(2);
    expect(filter?.match(/aeval='val\(ch\)\*\(1-/g)).toHaveLength(1);
    expect(filter).toContain('val(ch)*(1-' + (1 - 10 ** (-10 / 20)));
    expect(filter).toContain('clip((t-(' + 5005 / 60000 + '))/0.04,0,1)');
    expect(filter).toContain('clip((t-(' + 10010 / 60000 + '))/0.16,0,1)');
    expect(filter).toContain(
      'amix=inputs=2:normalize=0,apad=whole_len=8008,atrim=end_sample=8008,asetpts=N/SR/TB,volume=8dB[mix]',
    );
    expect(basename(result.args.at(-1) ?? '')).toContain('.' + basename(state.outputPath) + '.');
    expect(result.args.at(-1)).toMatch(/\.tmp\.mp4$/);
    expect(readdirSync(join(directory, 'exports'))).toEqual([basename(state.outputPath)]);
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});

it.each([
  [true, undefined, -16],
  [true, -22, -22],
  [false, -22, undefined],
] as const)(
  'FFmpeg 在整条混音末尾按响度开关 %s 和目标 %s 施加固定增益',
  async (normalizeLoudness, targetLufs, expected) => {
    const root = temporary();
    makeWork(root);
    const work = WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(root, 'linetest.json'), 'utf8')),
    );
    const config = new AppConfigStore(join(root, 'config'));
    const ffmpegPath = fakeFfmpeg(root, false);
    config.write(AppConfigSchema.parse({ ffmpegPath }));
    vi.stubEnv('LINETEST_CONFIG_DIR', config.configDir);
    vi.stubEnv('LINETEST_FFMPEG_PATH', join(root, 'unused'));
    const result = await exportWorkToMp4(
      work,
      root,
      { ...preset, normalizeLoudness, ...(targetLufs === undefined ? {} : { targetLufs }) },
      {
        outputPath: join(root, 'out.mp4'),
        signal: new AbortController().signal,
        rasterizer: () => ({ capture: async () => png, dispose() {} }),
      },
    );
    const { args } = JSON.parse(readFileSync(result, 'utf8')) as { args: string[] };
    const filter = args[args.indexOf('-filter_complex') + 1];
    expect(filter).toContain('apad=whole_len=8008,atrim=end_sample=8008,asetpts=N/SR/TB');
    expect(filter).not.toMatch(/loudnorm|alimiter|ebur128/);
    const measurement = join(root, 'measure');
    if (expected === undefined) {
      expect(existsSync(measurement)).toBe(false);
      expect(filter).not.toContain('volume=');
    } else {
      const scan = readFileSync(measurement, 'utf8').trim().split('\n');
      expect(scan).toHaveLength(1);
      expect(scan[0]).toContain('[0:a:0]');
      expect(scan[0]).toContain('asetpts=N/SR/TB,ebur128=peak=true');
      expect(filter).toContain(`volume=${expected + 24}dB[mix]`);
    }
    expect(existsSync(join(root, 'version'))).toBe(true);
  },
);

it('即使启用画布直出，全幅 HTML 也逐帧经截图合成送入 WebCodecs', async () => {
  const root = temporary();
  mkdirSync(join(root, 'scenes'));
  const path = 'scenes/demo.ts';
  writeFileSync(
    join(root, path),
    `
    export function renderFrame({localFrame}) {
      return '<div style="width:100%;height:100%;background:white">界面' + localFrame + '</div>';
    }`,
  );
  const work = coreDomain.create('界面导出', '16:9');
  work.tracks[0]?.clips.push(
    clip('ui', { kind: 'custom_scene', runtime: 'html', path, props: {} }, 0, 6000),
  );
  const { capture, dispatch, rasterizer } = webCodecsRasterizer();
  await exportWorkToMp4(
    work,
    root,
    { ...preset, fps: work.fps, preferFastCanvasEncode: true },
    {
      outputPath: join(root, 'out.mp4'),
      signal: new AbortController().signal,
      ffmpegPath: join(root, 'missing'),
      rasterizer,
    },
  );
  expect(capture).toHaveBeenCalledTimes(3);
  for (const [index, [html]] of capture.mock.calls.entries()) {
    expect(html).toContain('<foreignObject');
    expect(html).toContain('界面' + index);
    expect(html).not.toContain('data-surface-runtime');
  }
  expect(dispatch.mock.calls.filter(([method]) => method === 'addVideoFrame')).toHaveLength(3);
  expect(dispatch.mock.calls.map(([method]) => method)).not.toContain('addSurfaceVideoFrame');
});

it.each([
  { preferFastCanvasEncode: undefined, transparentFrame: undefined },
  { preferFastCanvasEncode: undefined, transparentFrame: 2 },
  { preferFastCanvasEncode: false, transparentFrame: undefined },
])(
  'WebCodecs 依帧选择编码路径，直通偏好 $preferFastCanvasEncode，透明帧 $transparentFrame',
  async ({ preferFastCanvasEncode, transparentFrame }) => {
    const root = temporary();
    mkdirSync(join(root, 'scenes'));
    writeFileSync(
      join(root, 'scenes/scene.ts'),
      'export function renderFrame(ctx) { ctx.clear("#ffffff"); }',
    );
    const work = coreDomain.create('画布', '16:9');
    const surface = {
      kind: 'custom_scene',
      runtime: 'canvas2d',
      path: 'scenes/scene.ts',
      props: {},
    };
    work.tracks[0]?.clips.push(
      clip('canvas', surface, 0, 12_000, {
        effects: [
          {
            id: 'mask',
            kind: 'privacy',
            mode: 'mask',
            range: { startTick: 8_000, endTick: 10_000 },
            region: { x: 0, y: 0, width: 0.5, height: 0.5 },
          },
        ],
      }),
      // F6 合成转场，预留 F7 验证回到完整后镜的直通路径。
      clip('next', surface, 12_000, 16_000),
    );
    work.transitions.push({
      id: 'dip',
      kind: 'dip_black',
      fromClipId: 'canvas',
      toClipId: 'next',
      durationTicks: 2_000,
    });
    work.tracks.push(
      {
        id: 'overlay',
        title: '标注',
        kind: 'overlay',
        clips: [clip('overlay', staticScene, 2_000, 4_000)],
      },
      {
        id: 'subtitle',
        title: '字幕',
        kind: 'cue',
        clips: [clip('caption', { kind: 'narration', text: '字幕回退', words: [] }, 6_000, 8_000)],
      },
    );
    const { capture, dispatch, rasterizer } = webCodecsRasterizer(transparentFrame);
    const result = await exportWorkToMp4(
      work,
      root,
      {
        ...preset,
        fps: { numerator: 30, denominator: 1 },
        ...(preferFastCanvasEncode === undefined ? {} : { preferFastCanvasEncode }),
      },
      {
        outputPath: join(root, 'out.mp4'),
        signal: new AbortController().signal,
        ffmpegPath: join(root, 'missing'),
        rasterizer,
      },
    );
    expect(readFileSync(result, 'utf8')).toBe('mp4');
    const frames = dispatch.mock.calls
      .filter(([method]) => method === 'addSurfaceVideoFrame' || method === 'addVideoFrame')
      .map(([method, frameIndex]) => [method, frameIndex]);
    expect(frames).toEqual(
      preferFastCanvasEncode === false
        ? [0, 1, 2, 3, 4, 5, 6, 7].map((index) => ['addVideoFrame', index])
        : [
            ['addSurfaceVideoFrame', 0],
            ['addVideoFrame', 1],
            ['addSurfaceVideoFrame', 2],
            ...(transparentFrame === 2 ? [['addVideoFrame', 2]] : []),
            ['addVideoFrame', 3],
            ['addVideoFrame', 4],
            ['addSurfaceVideoFrame', 5],
            ['addVideoFrame', 6],
            ['addSurfaceVideoFrame', 7],
          ],
    );
    expect(dispatch.mock.calls.filter(([method]) => method === 'renderSurfaceFrame')).toHaveLength(
      preferFastCanvasEncode === false ? 9 : 5,
    );
    expect(capture.mock.calls.some(([html]) => html.includes('停顿'))).toBe(true);
    expect(capture.mock.calls.some(([html]) => html.includes('字幕回退'))).toBe(true);
    if (preferFastCanvasEncode !== false) {
      expect(capture).toHaveBeenCalledTimes(transparentFrame === 2 ? 5 : 4);
      expect(dispatch).toHaveBeenCalledWith(
        'addSurfaceVideoFrame',
        0,
        expect.objectContaining({ runtime: 'canvas2d', frameIndex: 0, width: 320, height: 180 }),
        expect.stringContaining('renderFrame'),
      );
      for (const [, , bytes] of dispatch.mock.calls.filter(
        ([method]) => method === 'addVideoFrame',
      )) {
        expect(bytes).toBeInstanceOf(Uint8Array);
      }
    }
  },
);

it('直通帧前后的相同静帧重新写入 PNG，中间连续静帧仍可复用', async () => {
  const root = temporary();
  mkdirSync(join(root, 'scenes'));
  writeFileSync(
    join(root, 'scenes/three.ts'),
    'export function renderFrame(ctx) { ctx.render(); }',
  );
  const work = coreDomain.create('画布', '16:9');
  work.tracks[0]?.clips.push(
    clip(
      'three',
      { kind: 'custom_scene', runtime: 'three', path: 'scenes/three.ts', props: {} },
      4_000,
      6_000,
    ),
  );
  // 使用未发声的音轨延长时间轴，令画面 0、1、3 均为空画布。
  work.tracks.push({
    id: 'audio',
    title: '音轨',
    kind: 'audio',
    clips: [clip('padding', { kind: 'narration', text: '', words: [] }, 0, 8_000)],
  });
  const { capture, dispatch, rasterizer } = webCodecsRasterizer();
  await exportWorkToMp4(
    work,
    root,
    { ...preset, fps: { numerator: 30, denominator: 1 } },
    {
      outputPath: join(root, 'out.mp4'),
      signal: new AbortController().signal,
      ffmpegPath: join(root, 'missing'),
      rasterizer,
    },
  );
  expect(capture).toHaveBeenCalledTimes(2);
  expect(capture.mock.calls[0]).toEqual(capture.mock.calls[1]);
  const frames = dispatch.mock.calls.filter(([method]) => method === 'addVideoFrame');
  expect(frames).toEqual([
    ['addVideoFrame', 0, expect.any(Uint8Array)],
    ['addVideoFrame', 1],
    ['addVideoFrame', 3, expect.any(Uint8Array)],
  ]);
  expect(dispatch).toHaveBeenCalledWith(
    'addSurfaceVideoFrame',
    2,
    expect.objectContaining({ runtime: 'three' }),
    expect.any(String),
  );
});

it.each([
  [true, undefined, -16, false],
  [true, -20, -20, true],
  [false, -20, undefined, true],
] as const)(
  'WebCodecs 分别传递响度开关 %s、预设目标 %s 与小体积选项',
  async (normalizeLoudness, targetLufs, expected, compact) => {
    const root = temporary();
    makeWork(root);
    const work = WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(root, 'linetest.json'), 'utf8')),
    );
    const { dispatch, rasterizer } = webCodecsRasterizer();
    await exportWorkToMp4(
      work,
      root,
      {
        ...preset,
        compact,
        normalizeLoudness,
        ...(targetLufs === undefined ? {} : { targetLufs }),
      },
      {
        outputPath: join(root, 'out.mp4'),
        signal: new AbortController().signal,
        ffmpegPath: join(root, 'missing'),
        rasterizer,
      },
    );
    const start = dispatch.mock.calls.find(([method]) => method === 'encodeMp4WebCodecs');
    expect(start?.[1]).toMatchObject({ hasAudio: true });
    if (compact) expect(start?.[1]).toHaveProperty('compact', true);
    else expect(start?.[1]).not.toHaveProperty('compact');
    if (expected === undefined) expect(start?.[1]).not.toHaveProperty('targetLufs');
    else expect(start?.[1]).toHaveProperty('targetLufs', expected);
    expect(dispatch.mock.calls.filter(([method]) => method === 'addAudioClip')).toHaveLength(2);
  },
);

it('全片 PCM 的 RMS 近似归一化忽略静音块，保持声道比例并限制采样峰值', () => {
  const normalize = (channels: Float32Array[], targetLufs: number) =>
    normalizeMixedAudio(
      {
        length: channels[0]?.length ?? 0,
        sampleRate: 100,
        numberOfChannels: channels.length,
        getChannelData: (index) => channels[index] ?? new Float32Array(0),
      },
      targetLufs,
    );
  const left = new Float32Array(80).fill(0.04, 40);
  const right = new Float32Array(80).fill(0.02, 40);
  normalize([left, right], -16);
  const power = (left[40] ?? 0) ** 2 + (right[40] ?? 0) ** 2;
  expect(10 * Math.log10(power) - 0.691).toBeCloseTo(-16);
  expect(left[40]).toBeCloseTo((right[40] ?? 0) * 2);
  expect(left[39]).toBe(0);
  const impulse = new Float32Array(100).fill(0);
  impulse[0] = -1.2;
  normalize([impulse], -6);
  expect(impulse[0]).toBeCloseTo(-(10 ** (-1.5 / 20)));
  const silence = new Float32Array(80);
  normalize([silence], -16);
  expect(silence.every((sample) => sample === 0)).toBe(true);
});

it('cancel_job 终止已写入临时文件的子进程，目标从未出现', async () => {
  const root = temporary();
  const { host, directory, path } = await startExport(root, true);
  try {
    await vi.waitFor(() => expect(existsSync(join(root, 'pid'))).toBe(true), { timeout: 10_000 });
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(join(directory, 'exports'))).toEqual([
      expect.stringMatching(/^\.cancel\.mp4\..+\.tmp\.mp4$/),
    ]);
    const job = host.getSnapshot().jobs[0];
    if (!job) throw new Error('缺少任务');
    await host.dispatch({ type: 'cancel_job', jobId: job.id });
    expect(host.getSnapshot().jobs[0]?.state.status).toBe('cancelled');
    await vi.waitFor(() => expect(readdirSync(join(directory, 'exports'))).toEqual([]), {
      timeout: 10_000,
    });
    // Windows 的 TerminateProcess 不运行 SIGTERM 处理器，两端均须确认 PID 已释放。
    expect(existsSync(join(root, 'stopped'))).toBe(process.platform !== 'win32');
    expect(() => process.kill(Number(readFileSync(join(root, 'pid'), 'utf8')), 0)).toThrow();
  } finally {
    await host.close();
  }
});

it('两种编码器均不可用时报告失败，保留已有成片', async () => {
  const root = temporary();
  const path = join(root, 'existing.mp4');
  const dispose = vi.fn();
  writeFileSync(path, '原成片');
  await expect(
    exportWorkToMp4(coreDomain.create('空白', '16:9'), root, preset, {
      outputPath: path,
      signal: new AbortController().signal,
      ffmpegPath: join(root, 'missing'),
      rasterizer: () => ({ capture: async () => png, dispose }),
    }),
  ).rejects.toThrow('未找到外部 FFmpeg，WebCodecs 导出失败');
  expect(dispose).toHaveBeenCalledOnce();
  expect(readFileSync(path, 'utf8')).toBe('原成片');
  expect(readdirSync(root)).toEqual(['existing.mp4']);
});

it('采用的视频没有源帧时，导出拒绝把质检空态写进成片', async () => {
  const root = temporary();
  const path = join(root, 'video.mp4');
  const work = coreDomain.create('未解码视频', '16:9');
  work.assets.push({
    id: 'footage',
    sha256: '0'.repeat(64),
    kind: 'video',
    location: { kind: 'archived', path: 'assets/demo.mp4' },
    licenseStatus: 'owned',
  });
  work.tracks = [
    {
      id: 'main',
      title: '画面',
      kind: 'main',
      clips: [clip('demo', { kind: 'media', assetId: 'footage' }, 0, 10010)],
    },
  ];
  const capture = vi.fn(async () => png);
  await expect(
    exportWorkToMp4(work, root, preset, {
      outputPath: path,
      signal: new AbortController().signal,
      ffmpegPath: fakeFfmpeg(root, false),
      rasterizer: () => ({ capture, dispose() {} }),
    }),
  ).rejects.toThrow('缺少可渲染的素材帧');
  expect(capture).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(false);
  expect(readdirSync(root).some((name) => name.endsWith('.tmp.mp4'))).toBe(false);
});

it('HTML 自定义画面通过 lt-asset:// 直接内嵌作品登记图片时，离屏导出自动注入帧位图', async () => {
  const root = temporary();
  mkdirSync(join(root, 'assets'), { recursive: true });
  mkdirSync(join(root, 'scenes'), { recursive: true });
  writeFileSync(join(root, 'assets/card.png'), png);
  writeFileSync(
    join(root, 'scenes/hero.ts'),
    `export function renderFrame(ctx) {
      return {
        html: '<div class="card"><img src="' + ctx.asset('card-img') + '" /></div>',
        css: '.card { transform: perspective(900px) rotateY(-6deg); }',
      };
    }`,
  );
  const work = coreDomain.create('内嵌图片画布', '16:9');
  work.assets.push({
    id: 'card-img',
    sha256: 'c'.repeat(64),
    kind: 'image',
    location: { kind: 'archived', path: 'assets/card.png' },
    licenseStatus: 'owned',
  });
  work.tracks = [
    {
      id: 'main',
      title: '主画',
      kind: 'main',
      clips: [
        clip(
          'hero-clip',
          { kind: 'custom_scene', runtime: 'html', path: 'scenes/hero.ts', props: {} },
          0,
          10010,
        ),
      ],
    },
  ];
  const capturedHtmls: string[] = [];
  await exportWorkToMp4(work, root, preset, {
    outputPath: join(root, 'inline.mp4'),
    signal: new AbortController().signal,
    ffmpegPath: fakeFfmpeg(root, false),
    rasterizer: () => ({
      capture: async (html) => {
        capturedHtmls.push(html);
        return png;
      },
      dispose() {},
    }),
  });
  expect(capturedHtmls.length).toBeGreaterThan(0);
  expect(capturedHtmls[0]).toContain(`src="data:image/png;base64,${png.toString('base64')}"`);
  expect(capturedHtmls[0]).toContain('perspective(900px) rotateY(-6deg)');
  expect(capturedHtmls[0]).not.toContain('lt-asset://');
});
