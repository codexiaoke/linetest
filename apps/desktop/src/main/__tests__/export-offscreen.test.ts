import { applyFixture } from './media-fixtures.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  AppConfigSchema,
  ClipSchema,
  PreviewBranches,
  WorkDocumentSchema,
  type ExportPreset,
} from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../acp-bridge/compact-tools.js';
import { normalizeMixedAudio } from '../../offscreen/audio-loudness.js';
import type { OffscreenControls } from '../../offscreen/protocol.js';
import { AppConfigStore } from '../config-store.js';
import { runExportPreflight } from '../export-preflight.js';
import { overlayPreset, planOverlayExport } from '../overlay-export.js';
import { exportWorkToMp4, verifyFfmpegLicenseBanner } from '../media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  type FrameRasterizer,
} from '../offscreen-renderer.js';
import { coreDomain } from '../ports.js';
import { readPngSize } from '../video-frame-extractor.js';
import { WorkbenchHostController } from '../workbench-controller.js';
import { makeAnalysisVideo, testFfmpeg } from './asset-analysis-fixtures.js';

const roots: string[] = [];
function temporary() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-export-')));
  roots.push(root);
  return root;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const banner = 'ffmpeg version 8\nconfiguration: --enable-shared --disable-gpl';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);
const preset: ExportPreset = {
  aspectRatio: '16:9',
  widthPx: 320,
  heightPx: 180,
  fps: { numerator: 24000, denominator: 1001 },
  format: 'mp4',
};
const staticScene = {
  kind: 'primitive_scene',
  objects: [{ kind: 'callout_card', id: 'note', title: '停顿', body: '本帧保持' }],
  actions: [],
};

function clip(id: string, payload: unknown, startTick: number, endTick: number, overrides = {}) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    takes: [{ id: 'a', label: 'A', payload }],
    activeTakeId: 'a',
    ...overrides,
  });
}

it('许可证门禁仅放行可辨认的 LGPL 配置', () => {
  expect(() => verifyFfmpegLicenseBanner(banner)).not.toThrow();
  for (const flag of ['--enable-gpl', '--enable-nonfree'])
    expect(() => verifyFfmpegLicenseBanner(banner + ' ' + flag)).toThrow('许可证不合规');
  expect(() => verifyFfmpegLicenseBanner('ffmpeg version unknown')).toThrow('无法确认');
});

it.each(['16:9', '9:16'] as const)(
  '按 %s 画幅和语义锚点抽帧，读取安全素材与点击轨迹并报告越界元素',
  async (aspectRatio) => {
    const root = temporary(),
      captures = join(root, 'assets/captures');
    mkdirSync(captures, { recursive: true });
    writeFileSync(join(captures, 'frame.png'), png);
    writeFileSync(
      join(captures, 'frame.events.json'),
      JSON.stringify({ clicks: [{ tick: 0, x: 0.5, y: 0.5 }] }),
    );
    const work = coreDomain.create('抽帧', '16:9');
    work.assets.push({
      id: 'still',
      sha256: '0'.repeat(64),
      kind: 'image',
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/captures/frame.png' },
    });
    work.tracks = [
      {
        id: 'main',
        kind: 'main',
        title: '画面',
        clips: [
          clip('capture', { kind: 'media', assetId: 'still' }, 0, 60_000, {
            cues: [{ id: 'enter', label: '显示', atTick: 4000 }],
            effects: [
              {
                id: 'cursor',
                kind: 'cursor',
                range: { startTick: 0, endTick: 60_000 },
                smoothing: 0,
                showClicks: true,
              },
            ],
          }),
        ],
      },
      {
        id: 'overlay',
        kind: 'overlay',
        title: '标注',
        clips: [
          clip('overlay', staticScene, 0, 12000, {
            anchor: { targetClipId: 'capture', cueId: 'enter', offsetTicks: 0 },
            transform: {
              x: -0.9,
              y: 0,
              width: 1,
              height: 1,
              rotationDegrees: 0,
              opacity: 1,
              blendMode: 'normal',
              fit: 'contain',
            },
          }),
        ],
      },
    ];
    const capture = vi.fn(async (html: string) => {
        expect(html).toContain('<svg');
        return png;
      }),
      dispose = vi.fn();
    const factory = vi.fn(() => ({ capture, dispose }));
    const inspector = new OffscreenFrameInspector(factory);
    const input = { aspectRatio, frameIndices: [3, 0, 3] };
    const signal = new AbortController().signal;
    const { frames, contactSheet } = await inspector.inspect(work, input, signal, root);
    const [widthPx, heightPx] = aspectRatio === '16:9' ? [1920, 1080] : [1080, 1920];
    expect(factory).toHaveBeenCalledWith({ aspectRatio, widthPx, heightPx }, signal);
    const html = capture.mock.calls[0]?.[0];
    expect(html).toContain('data:image/png;base64,' + png.toString('base64'));
    expect(html).toContain('<circle');
    expect(html).toContain(`viewBox="0 0 ${widthPx} ${heightPx}"`);
    expect(html).toContain('停顿');
    expect(capture.mock.calls[1]?.[0]).not.toContain('停顿');
    expect(capture.mock.calls[2]?.[0]).toBe(html);
    // 多帧抽检合成为单张带 `#帧号` 角标的网格拼图，不再逐帧重复回传整图。
    expect(capture.mock.calls[3]?.[0]).toContain('#3');
    expect(capture.mock.calls[3]?.[0]).toContain('#0');
    expect(frames.map((f) => f.frameIndex)).toEqual(input.frameIndices);
    expect(frames[0]?.issues).toContainEqual(
      expect.objectContaining({ kind: 'outside_safe_area', elementIds: ['note'] }),
    );
    expect(frames.every((f) => f.image === undefined)).toBe(true);
    expect(contactSheet).toEqual({ mimeType: 'image/png', data: png.toString('base64') });
    expect(dispose).toHaveBeenCalledTimes(1);
    rmSync(join(captures, 'frame.events.json'));
    const outside = join(temporary(), 'private.json');
    writeFileSync(outside, '[]');
    symlinkSync(outside, join(captures, 'frame.events.json'));
    await expect(inspector.inspect(work, input, signal, root)).rejects.toThrow('链接或越界');
    expect(factory).toHaveBeenCalledTimes(1);
  },
);

it('渲染页一直未返回时取消，立即销毁且只销毁一次', async () => {
  const abort = new AbortController(),
    dispose = vi.fn();
  const inspector = new OffscreenFrameInspector(() => ({
    capture: async () => {
      abort.abort(new Error('取消抽帧'));
      return new Promise<Buffer>(() => {});
    },
    dispose,
  }));
  await expect(
    inspector.inspect(
      coreDomain.create('取消', '16:9'),
      { frameIndices: [0], aspectRatio: '16:9' },
      abort.signal,
    ),
  ).rejects.toThrow('取消抽帧');
  expect(dispose).toHaveBeenCalledTimes(1);
});

function fakeFfmpeg(root: string, waitForCancel: boolean) {
  const executable = join(root, 'ffmpeg');
  writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const png = Buffer.from(${JSON.stringify(png.toString('base64'))}, 'base64');
if (args[0] === '-version') {
  fs.writeFileSync(${JSON.stringify(join(root, 'version'))}, 'checked');
  console.log(${JSON.stringify(banner)});
} else if (args.includes('lavfi')) {
  process.exitCode = 1;
} else if (args.includes('image2pipe') && args.at(-1) === '-') {
  // 模拟离屏视频抽帧：按请求的帧数连续输出合法 PNG 字节流。
  const framesArg = args.indexOf('-frames:v');
  const count = framesArg >= 0 ? Math.max(1, Number(args[framesArg + 1])) : 1;
  process.stdout.write(Buffer.concat(Array.from({ length: count }, () => png)));
} else {
  const temp = args.at(-1);
  fs.writeFileSync(temp, 'partial');
  fs.writeFileSync(${JSON.stringify(join(root, 'pid'))}, String(process.pid));
  process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(join(root, 'stopped'))}, 'terminated'); process.exit(0); });
  const chunks = [];
  process.stdin.on('data', chunk => chunks.push(chunk));
  process.stdin.on('end', () => {
    if (${waitForCancel}) { setInterval(() => {}, 1000); return; }
    const bytes = Buffer.concat(chunks);
    const frames = bytes.length / png.length;
    for (let i = 0; i < bytes.length; i += png.length) {
      if (!bytes.subarray(i, i + png.length).equals(png)) process.exit(2);
    }
    fs.writeFileSync(temp, JSON.stringify({ frames, args }));
  });
}
`,
    { mode: 0o700 },
  );
  return executable;
}

function makeWork(directory: string) {
  mkdirSync(join(directory, 'assets'), { recursive: true });
  writeFileSync(join(directory, 'assets/tone.wav'), 'synthetic');
  const work = coreDomain.create('../讲解', '16:9');
  work.assets.push({
    id: 'tone',
    sha256: '1'.repeat(64),
    kind: 'audio',
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/tone.wav' },
  });
  work.tracks = [
    {
      id: 'main',
      title: '画面',
      kind: 'main',
      clips: [
        clip('still', staticScene, 0, 10010, {
          cues: [{ id: 'hit', label: '开始', atTick: 5005 }],
        }),
      ],
    },
    {
      id: 'voice',
      title: '旁白',
      kind: 'voice',
      clips: [
        clip('voice', { kind: 'narration', text: '入场', words: [], assetId: 'tone' }, 0, 5005, {
          anchor: { targetClipId: 'still', cueId: 'hit', offsetTicks: 0 },
          effects: [
            { kind: 'gain', id: 'gain', gainDb: -6, range: { startTick: 0, endTick: 2503 } },
          ],
        }),
      ],
    },
  ];
  work.tracks.push({
    id: 'music',
    kind: 'audio',
    title: '背景音乐',
    clips: [clip('music', { kind: 'media', stream: 'audio', assetId: 'tone' }, 0, 10010)],
  });
  writeFileSync(join(directory, 'linetest.json'), JSON.stringify(WorkDocumentSchema.parse(work)));
}

async function startExport(root: string, cancel: boolean) {
  const directory = join(root, 'work'),
    path = join(directory, 'exports/cancel.mp4');
  makeWork(directory);
  const capture = vi.fn(async (html: string) => {
      expect(html).toContain('<svg');
      return png;
    }),
    dispose = vi.fn();
  const ffmpegPath = fakeFfmpeg(root, cancel);
  const progress: number[] = [];
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    exportWork: (work, p, file, signal, update, dir) =>
      exportWorkToMp4(
        work,
        p,
        file,
        signal,
        (fraction) => {
          progress.push(fraction);
          update(fraction);
        },
        dir,
        { ffmpegPath, rasterizer: () => ({ capture, dispose }) },
      ),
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
      'amix=inputs=2:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[mix]',
    );
    expect(result.args.at(-1)).toContain('/.' + basename(state.outputPath) + '.');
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
  'FFmpeg 在整条混音末尾按响度开关 %s 和目标 %s 配置 loudnorm',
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
      { ...preset, normalizeLoudness, ...(targetLufs === undefined ? {} : { targetLufs }) },
      join(root, 'out.mp4'),
      new AbortController().signal,
      () => {},
      root,
      { rasterizer: () => ({ capture: async () => png, dispose() {} }) },
    );
    const { args } = JSON.parse(readFileSync(result, 'utf8')) as { args: string[] };
    const filter = args[args.indexOf('-filter_complex') + 1];
    if (expected === undefined) expect(filter).not.toContain('loudnorm');
    else
      expect(filter).toContain(
        `amix=inputs=2:normalize=0,loudnorm=I=${expected}:TP=-1.5:LRA=11,aresample=48000[mix]`,
      );
    expect(existsSync(join(root, 'version'))).toBe(true);
  },
);

function webCodecsRasterizer(transparentFrame?: number) {
  const capture = vi.fn<(html: string) => Promise<Buffer>>(async () => png);
  const dispatch = vi.fn<(method: keyof OffscreenControls, ...args: unknown[]) => Promise<unknown>>(
    async (method, frameIndex) => {
      if (
        method === 'renderSurfaceFrame' ||
        (method === 'addSurfaceVideoFrame' && frameIndex === transparentFrame)
      )
        return `data:image/png;base64,${png.toString('base64')}`;
      if (method === 'finishMp4') return 3;
      if (method === 'readMp4Chunk') return Buffer.from('mp4').toString('base64');
    },
  );
  const rasterizer = () => ({
    capture,
    callPage: dispatch as NonNullable<FrameRasterizer['callPage']>,
    dispose: vi.fn(),
  });
  return { capture, dispatch, rasterizer };
}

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
    { ...preset, fps: work.fps, preferFastCanvasEncode: true },
    join(root, 'out.mp4'),
    new AbortController().signal,
    () => {},
    root,
    { ffmpegPath: join(root, 'missing'), rasterizer },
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
      clip('next', surface, 12_000, 14_000),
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
      {
        ...preset,
        fps: { numerator: 30, denominator: 1 },
        ...(preferFastCanvasEncode === undefined ? {} : { preferFastCanvasEncode }),
      },
      join(root, 'out.mp4'),
      new AbortController().signal,
      () => {},
      root,
      { ffmpegPath: join(root, 'missing'), rasterizer },
    );
    expect(readFileSync(result, 'utf8')).toBe('mp4');
    const frames = dispatch.mock.calls
      .filter(([method]) => method === 'addSurfaceVideoFrame' || method === 'addVideoFrame')
      .map(([method, frameIndex]) => [method, frameIndex]);
    expect(frames).toEqual(
      preferFastCanvasEncode === false
        ? [0, 1, 2, 3, 4, 5, 6].map((index) => ['addVideoFrame', index])
        : [
            ['addSurfaceVideoFrame', 0],
            ['addVideoFrame', 1],
            ['addSurfaceVideoFrame', 2],
            ...(transparentFrame === 2 ? [['addVideoFrame', 2]] : []),
            ['addVideoFrame', 3],
            ['addVideoFrame', 4],
            ['addVideoFrame', 5],
            ['addSurfaceVideoFrame', 6],
          ],
    );
    expect(dispatch.mock.calls.filter(([method]) => method === 'renderSurfaceFrame')).toHaveLength(
      preferFastCanvasEncode === false ? 8 : 5,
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
    { ...preset, fps: { numerator: 30, denominator: 1 } },
    join(root, 'out.mp4'),
    new AbortController().signal,
    () => {},
    root,
    { ffmpegPath: join(root, 'missing'), rasterizer },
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
  [true, undefined, -16],
  [true, -20, -20],
  [false, -20, undefined],
] as const)(
  'WebCodecs 将响度开关 %s 和预设目标 %s 传至离线混音',
  async (normalizeLoudness, targetLufs, expected) => {
    const root = temporary();
    makeWork(root);
    const work = WorkDocumentSchema.parse(
      JSON.parse(readFileSync(join(root, 'linetest.json'), 'utf8')),
    );
    const { dispatch, rasterizer } = webCodecsRasterizer();
    await exportWorkToMp4(
      work,
      { ...preset, normalizeLoudness, ...(targetLufs === undefined ? {} : { targetLufs }) },
      join(root, 'out.mp4'),
      new AbortController().signal,
      () => {},
      root,
      { ffmpegPath: join(root, 'missing'), rasterizer },
    );
    const start = dispatch.mock.calls.find(([method]) => method === 'encodeMp4WebCodecs');
    expect(start?.[1]).toMatchObject({ hasAudio: true });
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
    // 子进程启动要经过打开作品、预检与首帧栅格化；全量并行跑时机器负载高，默认 1 秒等待会误报。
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
    expect(existsSync(join(root, 'stopped'))).toBe(true);
    expect(() => process.kill(Number(readFileSync(join(root, 'pid'), 'utf8')), 0)).toThrow();
  } finally {
    await host.close();
  }
});

it('两种编码器均不可用时报告失败，保留已有成片', async () => {
  const root = temporary(),
    path = join(root, 'existing.mp4'),
    dispose = vi.fn();
  writeFileSync(path, '原成片');
  await expect(
    exportWorkToMp4(
      coreDomain.create('空白', '16:9'),
      preset,
      path,
      new AbortController().signal,
      () => {},
      root,
      {
        ffmpegPath: join(root, 'missing'),
        rasterizer: () => ({ capture: async () => png, dispose }),
      },
    ),
  ).rejects.toThrow('未找到外部 FFmpeg，WebCodecs 导出失败');
  expect(dispose).toHaveBeenCalledOnce();
  expect(readFileSync(path, 'utf8')).toBe('原成片');
  expect(readdirSync(root)).toEqual(['existing.mp4']);
});

it('采用的视频没有源帧时，导出拒绝把质检空态写进成片', async () => {
  const root = temporary(),
    path = join(root, 'video.mp4');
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
    exportWorkToMp4(work, preset, path, new AbortController().signal, () => {}, root, {
      ffmpegPath: fakeFfmpeg(root, false),
      rasterizer: () => ({ capture, dispose() {} }),
    }),
  ).rejects.toThrow('缺少可渲染的素材帧');
  expect(capture).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(false);
  expect(readdirSync(root).some((name) => name.endsWith('.tmp.mp4'))).toBe(false);
});

it('外部登记图片在抽检与导出时均可见，替换原件后抽检只报告缺帧', async () => {
  const root = temporary(),
    outside = join(temporary(), 'frame.png');
  writeFileSync(outside, png);
  const work = coreDomain.create('外部图', '16:9');
  work.assets.push({
    id: 'image',
    kind: 'image',
    licenseStatus: 'unconfirmed',
    sha256: createHash('sha256').update(png).digest('hex'),
    location: { kind: 'external', path: outside },
  });
  work.tracks[0]?.clips.push(clip('pic', { kind: 'media', assetId: 'image' }, 0, 6000));
  const signal = new AbortController().signal;
  const capture = vi.fn<(html: string) => Promise<Buffer>>(async () => png);
  const factory = () => ({ capture, dispose() {} });
  const inspector = new OffscreenFrameInspector(factory);
  await inspector.inspect(work, { frameIndices: [0], aspectRatio: '16:9' }, signal, root);
  expect(capture.mock.calls[0]?.[0]).toContain('data:image/png;base64,' + png.toString('base64'));
  capture.mockClear();
  await exportWorkToMp4(work, preset, join(root, 'out.mp4'), signal, () => {}, root, {
    ffmpegPath: fakeFfmpeg(root, false),
    rasterizer: factory,
  });
  expect(capture.mock.calls[0]?.[0]).toContain('data:image/png;base64,' + png.toString('base64'));
  capture.mockClear();
  const replaced = Buffer.concat([png, Buffer.from('changed')]);
  writeFileSync(outside, replaced);
  const inspected = await inspector.inspect(
    work,
    { frameIndices: [0], aspectRatio: '16:9' },
    signal,
    root,
  );
  expect(inspected.frames[0]?.issues).toContainEqual(
    expect.objectContaining({ kind: 'media_decode_failed' }),
  );
  expect(capture.mock.calls[0]?.[0]).not.toContain(replaced.toString('base64'));
  expect(JSON.stringify(inspected)).not.toContain(outside);
});

function externalVideo(source: string, proxy: Buffer) {
  const root = temporary();
  const work = coreDomain.create('外部视频', '16:9');
  const sourceSha256 = createHash('sha256').update(readFileSync(source)).digest('hex');
  work.assets.push({
    id: 'footage',
    kind: 'video',
    sha256: sourceSha256,
    licenseStatus: 'owned',
    location: { kind: 'external', path: source },
  });
  work.tracks[0]?.clips.push(
    clip('shot', { kind: 'media', assetId: 'footage' }, 0, 120000, { title: '海边' }),
  );
  const dir = join(root, '.linetest/proxies');
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, sourceSha256.slice(0, 16));
  const path = stem + '.720p.mp4';
  writeFileSync(path, proxy);
  const index = {
    version: 2,
    sourceSha256,
    sourceWidthPx: 96,
    sourceHeightPx: 64,
    ticksPerSecond: 60000,
    sourceFrameTicks: Array.from({ length: 20 }, (_, i) => 3000 + i * 6000),
    proxySha256: createHash('sha256').update(proxy).digest('hex'),
    proxySizeBytes: proxy.length,
  };
  writeFileSync(stem + '.index.json', JSON.stringify(index));
  return { work, root, path, index };
}

it.skipIf(!testFfmpeg)('外部视频抽检按原件尺寸合成代理位图，导出仍读原件', async () => {
  if (!testFfmpeg) throw Error('缺少随包 FFmpeg');
  const source = join(temporary(), 'original.mp4');
  const proxy = join(temporary(), 'small.mp4');
  makeAnalysisVideo(source, false);
  // 故意使代理的存储宽高比与原件不同，验证布局不会被解码器回报的小图尺寸覆盖。
  execFileSync(testFfmpeg, [
    '-v',
    'error',
    '-i',
    source,
    '-vf',
    'scale=48:30',
    '-c:v',
    'mpeg4',
    proxy,
  ]);
  const { work, root, path } = externalVideo(source, readFileSync(proxy));
  const signal = new AbortController().signal;
  const ffmpeg = { command: testFfmpeg, env: process.env, source: 'env' as const };
  const bitmap = (html: string) => {
    const encoded = /data:image\/png;base64,([A-Za-z0-9+/=]+)/u.exec(html)?.[1];
    return Buffer.from(encoded ?? '', 'base64');
  };
  const original = await prepareOffscreenFrames(work, preset, signal, root, true, ffmpeg);
  const exported = await original.at(0, 'export');
  expect(readPngSize(bitmap(exported.html))).toEqual({ widthPx: 96, heightPx: 64 });
  rmSync(source);
  const scenes = await prepareOffscreenFrames(work, preset, signal, root, false, ffmpeg);
  const inspected = await scenes.at(0, 'inspect');
  expect(inspected.html).not.toContain('素材帧待解码');
  expect(readPngSize(bitmap(inspected.html))).toEqual({ widthPx: 48, heightPx: 30 });
  expect(inspected.frame.layers[0]?.media?.imageBox).toEqual(
    exported.frame.layers[0]?.media?.imageBox,
  );
  expect(inspected.issues).toEqual([]);
  await expect(scenes.at(0, 'export')).rejects.toThrow('缺少可渲染的素材帧');
  const capture = vi.fn<FrameRasterizer['capture']>(async () => png);
  const inspector = new OffscreenFrameInspector(() => ({ capture, dispose() {} }));
  await inspector.inspect(work, { frameIndices: [30, 32], aspectRatio: '16:9' }, signal, root);
  // 第 30 帧为 1 秒，原片首帧偏移 50 毫秒，此时仍应看到黑场，下一次采样已是白场。
  const black = bitmap(capture.mock.calls[0]?.[0] ?? '');
  const white = bitmap(capture.mock.calls[1]?.[0] ?? '');
  expect(black).toEqual(bitmap(inspected.html));
  expect(readPngSize(white)).toEqual({ widthPx: 48, heightPx: 30 });
  expect(white).not.toEqual(black);
  // 哈希校验后代理被替换，旧解码器不得重新打开另一份内容。
  renameSync(proxy, path);
  expect((await scenes.at(1, 'inspect')).issues[0]?.kind).toBe('media_decode_failed');
});

it('离屏页回退解码仅上传已校验的代理，空画布按占位报告', async () => {
  const source = join(temporary(), 'original.mp4');
  writeFileSync(source, 'original');
  const proxy = Buffer.from('proxy');
  const { work, root } = externalVideo(source, proxy);
  const scenes = await prepareOffscreenFrames(work, preset, new AbortController().signal, root);
  const dispatch = vi.fn(async (method: keyof OffscreenControls, ...args: unknown[]) => {
    if (method === 'loadVideoAsset') return;
    if (method !== 'decodeVideoFrame') throw Error('意外的离屏调用');
    const dataUrl = args[1] === 0 ? 'data:image/png;base64,' + png.toString('base64') : 'data:,';
    return { dataUrl, widthPx: 1, heightPx: 1 };
  });
  const callPage = dispatch as NonNullable<FrameRasterizer['callPage']>;
  const first = await scenes.at(0, 'inspect', callPage);
  expect(dispatch).toHaveBeenCalledWith(
    'loadVideoAsset',
    'footage',
    'video/mp4',
    proxy.toString('base64'),
  );
  expect(first.frame.layers[0]?.media?.imageBox).toMatchObject({ width: 270, height: 180 });
  expect(first.issues).toEqual([]);
  expect((await scenes.at(6, 'inspect', callPage)).issues[0]?.kind).toBe('media_decode_failed');
});

it.each(['缺失', '指纹不符', '原件不符', '越界软链', '解码失败'])(
  '外部视频代理%s时逐帧报告占位，MCP 摘要保留帧号和原因',
  async (failure) => {
    const source = join(temporary(), 'outside.mp4');
    writeFileSync(source, 'original');
    const { work, root, path, index } = externalVideo(source, Buffer.from('broken'));
    if (failure === '缺失') rmSync(path);
    if (failure === '指纹不符') writeFileSync(path, 'change');
    if (failure === '原件不符') {
      index.sourceSha256 = index.sourceSha256.slice(0, 16) + '0'.repeat(48);
      writeFileSync(path.replace('.720p.mp4', '.index.json'), JSON.stringify(index));
    }
    if (failure === '越界软链') {
      rmSync(path);
      writeFileSync(source, 'broken');
      symlinkSync(source, path);
    }
    vi.stubEnv('LINETEST_FFMPEG_PATH', join(root, 'missing'));
    const capture = vi.fn<FrameRasterizer['capture']>(async () => png);
    const callPage = vi.fn(async () => {
      throw Error('无法解码');
    });
    const inspector = new OffscreenFrameInspector(() => ({ capture, callPage, dispose() {} }));
    const result = PreviewBranches.frames.output.parse(
      await inspector.inspect(
        work,
        { frameIndices: [7], aspectRatio: '16:9' },
        new AbortController().signal,
        root,
      ),
    );
    expect(callPage).toHaveBeenCalledTimes(failure === '解码失败' ? 1 : 0);
    expect(capture.mock.calls[0]?.[0]).toContain('素材帧待解码');
    expect(result.frames[0]?.issues).toContainEqual({
      kind: 'media_decode_failed',
      elementIds: ['shot'],
      message: expect.stringMatching(/海边.*没能解码.*占位/),
    });
    const text = buildCompactMcpToolResult(result).content.find((item) => item.type === 'text');
    expect(text).toMatchObject({ text: expect.stringMatching(/"frameIndex":7.*没能解码.*占位/) });
  },
);

it('录屏/视频素材与 custom_scene 均可经离屏管线真实解码、渲染并完成 MP4 导出', async () => {
  const root = temporary();
  mkdirSync(join(root, 'assets/captures'), { recursive: true });
  mkdirSync(join(root, 'scenes'), { recursive: true });
  const fakeVideo = Buffer.from('synthetic-mp4-bytes');
  writeFileSync(join(root, 'assets/captures/rec.mp4'), fakeVideo);
  writeFileSync(
    join(root, 'scenes/meter.ts'),
    `export function renderFrame(ctx: { localFrame: number; width: number }): string {
      return \`<rect data-scene="meter" x="10" y="10" width="\${ctx.width - 20}" height="40"/><text x="24" y="36">帧-\${ctx.localFrame}</text>\`;
    }`,
  );
  const work = coreDomain.create('视频与自定义', '16:9');
  work.assets.push({
    id: 'cap',
    sha256: createHash('sha256').update(fakeVideo).digest('hex'),
    kind: 'video',
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/captures/rec.mp4' },
  });
  work.tracks[0]?.clips.push(
    clip('rec', { kind: 'media', assetId: 'cap' }, 0, 5005),
    clip('meter', { kind: 'custom_scene', path: 'scenes/meter.ts', props: {} }, 5005, 10010),
  );
  const capture = vi.fn<(html: string) => Promise<Buffer>>(async () => png);
  const outPath = join(root, 'mixed.mp4');
  await exportWorkToMp4(work, preset, outPath, new AbortController().signal, () => {}, root, {
    ffmpegPath: fakeFfmpeg(root, false),
    rasterizer: () => ({ capture, dispose() {} }),
  });
  expect(existsSync(outPath)).toBe(true);
  const htmls = capture.mock.calls.map((c) => c[0]);
  expect(htmls.some((h) => h.includes('data:image/png;base64,' + png.toString('base64')))).toBe(
    true,
  );
  expect(htmls.some((h) => h.includes('data-scene="meter"') && h.includes('帧-0'))).toBe(true);
});

it('OffscreenFrameInspector 对归档视频抽帧时会读取设置中的 ffmpegPath', async () => {
  const root = temporary();
  mkdirSync(join(root, 'assets/captures'), { recursive: true });
  const fakeVideo = Buffer.from('synthetic-inspect-video');
  writeFileSync(join(root, 'assets/captures/rec.mp4'), fakeVideo);
  const work = coreDomain.create('抽帧设置路径', '16:9');
  work.assets.push({
    id: 'cap',
    sha256: createHash('sha256').update(fakeVideo).digest('hex'),
    kind: 'video',
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/captures/rec.mp4' },
  });
  work.tracks[0]?.clips.push(clip('rec', { kind: 'media', assetId: 'cap' }, 0, 5005));

  const configDir = join(root, 'config');
  const configuredFfmpeg = fakeFfmpeg(root, false);
  new AppConfigStore(configDir).write(AppConfigSchema.parse({ ffmpegPath: configuredFfmpeg }));
  vi.stubEnv('LINETEST_CONFIG_DIR', configDir);
  vi.stubEnv('LINETEST_FFMPEG_PATH', join(root, 'unused-env-ffmpeg'));

  const capture = vi.fn<(html: string) => Promise<Buffer>>(async () => png);
  const inspector = new OffscreenFrameInspector(() => ({ capture, dispose() {} }));
  await inspector.inspect(
    work,
    { frameIndices: [0], aspectRatio: '16:9' },
    new AbortController().signal,
    root,
  );
  expect(existsSync(join(root, 'version'))).toBe(true);
  expect(capture.mock.calls[0]?.[0]).toContain('data:image/png;base64,' + png.toString('base64'));
});

it('readCustomScene 仅编译作品引用文件；preflightExport 检出缺失素材、未确认授权与非法自定义画面', async () => {
  const root = temporary(),
    directory = join(root, 'work');
  mkdirSync(join(directory, 'scenes'), { recursive: true });
  writeFileSync(
    join(directory, 'scenes/good.ts'),
    `export function renderFrame(ctx: { localFrame: number }): string { return '<text>' + ctx.localFrame + '</text>'; }`,
  );
  writeFileSync(
    join(directory, 'scenes/bad.ts'),
    `export function renderFrame(): string { return String(Math.random()); }`,
  );
  const host = new WorkbenchHostController({ config: new AppConfigStore(join(root, 'cfg')) });
  try {
    await host.dispatch({ type: 'create_work', title: '预检', directory });
    applyFixture(host, {
      type: 'register_asset',
      asset: {
        id: 'missing-pic',
        sha256: '2'.repeat(64),
        kind: 'image',
        licenseStatus: 'unconfirmed',
        location: { kind: 'archived', path: 'assets/missing.png' },
      },
    });
    applyFixture(host, {
      type: 'add_clip',
      trackId: 'main',
      clip: clip('c1', { kind: 'custom_scene', path: 'scenes/good.ts', props: {} }, 0, 30000),
    });
    applyFixture(host, {
      type: 'add_clip',
      trackId: 'main',
      clip: clip('c2', { kind: 'media', assetId: 'missing-pic' }, 30000, 60000),
    });
    const compiled = await host.readCustomScene('scenes/good.ts');
    expect(compiled).toContain('renderFrame');
    await expect(host.readCustomScene('scenes/bad.ts')).rejects.toThrow('未在当前作品中引用');

    applyFixture(host, {
      type: 'add_clip',
      trackId: 'main',
      clip: clip('c3', { kind: 'custom_scene', path: 'scenes/bad.ts', props: {} }, 60000, 90000),
    });
    const report = await host.preflightExport(['16:9', '9:16']);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ severity: 'error', category: 'missing_asset' }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ severity: 'error', category: 'custom_scene' }),
    );
  } finally {
    await host.close();
  }
});

it('OffscreenFrameInspector 批量抽帧对不同帧 Canvas 2D 自定义画面产出互异 HTML 与拼图切片', async () => {
  const root = temporary();
  mkdirSync(join(root, 'scenes'), { recursive: true });
  writeFileSync(
    join(root, 'scenes/two-frames.ts'),
    'export function renderFrame(ctx) { ctx.clear(ctx.localFrame < 30 ? "#dc2626" : "#16a34a"); }',
  );
  const work = coreDomain.create('多帧拼图去重验证', '16:9');
  work.tracks[0]?.clips.push(
    clip(
      'c2d',
      { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/two-frames.ts', props: {} },
      0,
      240_000,
    ),
  );
  const capturedHtmls: string[] = [];
  const callPage = vi.fn(async (method: keyof OffscreenControls, ...args: unknown[]) => {
    if (method === 'renderSurfaceFrame') {
      const surface = args[0] as { frameIndex: number };
      return (
        'data:image/png;base64,' + Buffer.from(`SURFACE-${surface.frameIndex}`).toString('base64')
      );
    }
    return undefined;
  });
  const capture = vi.fn(async (html: string) => {
    capturedHtmls.push(html);
    const hash = createHash('sha256').update(html).digest('hex').slice(0, 12);
    return Buffer.from(`CAPTURED-${hash}`);
  });
  const inspector = new OffscreenFrameInspector(() => ({
    capture,
    callPage: callPage as NonNullable<FrameRasterizer['callPage']>,
    dispose() {},
  }));
  const result = await inspector.inspect(
    work,
    { aspectRatio: '16:9', frameIndices: [10, 70] },
    new AbortController().signal,
    root,
  );
  expect(result.frames.map((f) => f.frameIndex)).toEqual([10, 70]);
  expect(capturedHtmls).toHaveLength(3);
  expect(capturedHtmls[0]).not.toBe(capturedHtmls[1]);
  const sheetHtml = capturedHtmls[2] ?? '';
  expect(sheetHtml).toContain('#10');
  expect(sheetHtml).toContain('#70');
  const tileUrls = [...sheetHtml.matchAll(/href="(data:image\/png;base64,[^"]+)"/g)].map(
    (m) => m[1],
  );
  expect(tileUrls).toHaveLength(2);
  expect(tileUrls[0]).not.toBe(tileUrls[1]);
  expect(result.contactSheet?.data).toBeTruthy();
});

/** 从 ACP 入口经真实队列和离屏管道，只替换窗口和 FFmpeg 进程。合成旁白故意留有错误指纹。 */
async function overlayHost(cancel = false, missing = false) {
  const root = temporary();
  const directory = join(root, 'work');
  makeWork(directory);
  const ffmpegPath = missing ? join(root, 'missing') : fakeFfmpeg(root, cancel);
  const capture = vi.fn(async (html: string) => {
    expect(html).toContain('background-color:transparent');
    return png;
  });
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    exportWork: (work, p, file, signal, progress, dir, options) =>
      exportWorkToMp4(work, p, file, signal, progress, dir, {
        ...options,
        ffmpegPath,
        rasterizer: () => ({ capture, dispose() {} }),
      }),
  });
  await host.dispatch({ type: 'open_work', directory });
  const current = host['current'];
  if (!current) throw new Error('缺少临时作品');
  const request = new AbortController();
  const run = (includeSubtitles?: boolean) =>
    current.acp['host'].tool(
      'export',
      { kind: 'video', layer: 'overlay', preset, includeSubtitles },
      request.signal,
    );
  return { root, dir: join(directory, 'exports'), host, request, run, capture };
}

it('无包装不建文件；字幕可独立导出，沿用主画节点、完整时间轴和作品帧率，忽略音频指纹', async () => {
  const { dir, host, run, capture } = await overlayHost();
  try {
    await expect(run()).rejects.toThrow('没有可导出的包装元素');
    expect(readdirSync(dir)).toEqual([]);
    const result = await run(true);
    expect(result).toMatchObject({
      outputPath: 'exports/___讲解-包装层.mov',
      overlay: { includeSubtitles: true, alpha: 'straight', encoder: 'FFmpeg prores_ks' },
    });
    const encoded = JSON.parse(readFileSync(join(dir, '___讲解-包装层.mov'), 'utf8'));
    expect(encoded.frames).toBe(6);
    expect(encoded.args).toEqual(
      expect.arrayContaining(['30/1', '-an', 'prores_ks', '4444', 'yuva444p10le']),
    );
    expect(capture.mock.calls[0]?.[0]).not.toContain('入场');
    expect(capture.mock.calls.some(([html]) => html.includes('入场'))).toBe(true);
    for (const [html] of capture.mock.calls) {
      expect(html).not.toContain('data-clip-id="still"');
    }
  } finally {
    await host.close();
  }
});

it('透明导出不降级到 WebCodecs', async () => {
  const { dir, host, run, capture } = await overlayHost(false, true);
  try {
    await expect(run(true)).rejects.toThrow('WebCodecs');
    expect(capture).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    await host.close();
  }
});

it('ACP 取消包装导出后终止编码进程并清理临时 MOV', async () => {
  const { root, dir, host, request, run } = await overlayHost(true);
  try {
    const pending = run(true);
    const pidFile = join(root, 'pid');
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 10000 });
    expect(readdirSync(dir)).toEqual([expect.stringMatching(/\.tmp\.mov$/)]);
    request.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]), { timeout: 10000 });
    expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).toThrow();
  } finally {
    await host.close();
  }
});

it('竖屏包装按原片节点显示原语与标注并保留主轨时长，独立叠加图片仍参与预检', async () => {
  const work = coreDomain.create('竖版', '9:16');
  const root = temporary();
  work.tracks[0]?.clips.push(
    clip('base', staticScene, 0, 60000, { cues: [{ id: 'enter', atTick: 20000, label: '开始' }] }),
  );
  const overlay = work.tracks[1];
  if (!overlay) throw new Error('缺少叠加轨');
  overlay.clips.push(
    clip('note', staticScene, 0, 20000, {
      anchor: { targetClipId: 'base', cueId: 'enter', offsetTicks: 0 },
      effects: [
        {
          id: 'stamp',
          kind: 'annotation',
          shape: 'stamp',
          label: '确认',
          range: { startTick: 0, endTick: 20000 },
          region: { x: 0.2, y: 0.1, width: 0.5, height: 0.3 },
        },
      ],
    }),
  );
  const output = overlayPreset(work, preset, false);
  expect(output).toMatchObject({ widthPx: 180, heightPx: 320, aspectRatio: '9:16', fps: work.fps });
  const plan = planOverlayExport(work, output);
  const scenes = await prepareOffscreenFrames(
    work,
    { ...output, overlayClipIds: plan.clipIds },
    new AbortController().signal,
    root,
    true,
    undefined,
    undefined,
    undefined,
    plan,
  );
  expect(scenes.totalFrames).toBe(30);
  expect((await scenes.at(9, 'export')).frame.layers).toEqual([]);
  const { html } = await scenes.at(15, 'export');
  expect(html).toContain('确认');
  expect(html).toContain('本帧保持');
  expect(html).not.toContain('data-clip-id="base"');
  work.assets.push({
    id: 'logo',
    kind: 'image',
    licenseStatus: 'owned',
    sha256: '1'.repeat(64),
    location: { kind: 'archived', path: 'assets/logo.png' },
  });
  overlay.clips.push(clip('logo', { kind: 'media', assetId: 'logo' }, 40000, 60000));
  const preflight = await runExportPreflight(
    work,
    root,
    ['9:16'],
    undefined,
    undefined,
    planOverlayExport(work, output),
  );
  expect(preflight.ok).toBe(false);
  expect(preflight.issues).toContainEqual(
    expect.objectContaining({ category: 'missing_asset', targetId: 'logo' }),
  );
});

it('精华版只预检和读取入选素材，切点前的转场需要下一个画面', async () => {
  const root = temporary(),
    directory = join(root, 'work');
  mkdirSync(directory);
  const work = coreDomain.create('仅导出首秒', '16:9');
  work.tracks[0]?.clips.push(
    clip('first', staticScene, 0, 120000),
    clip(
      'second',
      { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/lost.ts', props: {} },
      120000,
      180000,
    ),
    clip('third', { kind: 'media', assetId: 'image' }, 180000, 240000),
  );
  for (const kind of ['image', 'audio'] as const)
    work.assets.push({
      id: kind,
      kind,
      sha256: createHash('sha256').update(kind).digest('hex'),
      licenseStatus: 'owned',
      location: {
        kind: 'archived',
        path: kind === 'image' ? 'assets/missing.png' : 'assets/missing.wav',
      },
    });
  work.tracks
    .find((t) => t.kind === 'audio')
    ?.clips.push(
      clip('other', { kind: 'media', stream: 'audio', assetId: 'audio' }, 120000, 180000),
    );
  work.transitions.push({
    id: 'fade',
    kind: 'fade',
    fromClipId: 'first',
    toClipId: 'second',
    durationTicks: 30000,
  });
  work.cuts = [
    { id: 'clean', title: '首秒', segments: [{ startTick: 0, endTick: 60000 }] },
    { id: 'transition', title: '转场', segments: [{ startTick: 90000, endTick: 120000 }] },
  ];
  writeFileSync(join(directory, 'linetest.json'), JSON.stringify(WorkDocumentSchema.parse(work)));
  const ffmpegPath = fakeFfmpeg(root, false);
  const host = new WorkbenchHostController({
    config: new AppConfigStore(join(root, 'config')),
    exportWork: (work, p, file, signal, update, dir, options) =>
      exportWorkToMp4(work, p, file, signal, update, dir, {
        ...options,
        ffmpegPath,
        rasterizer: () => ({ capture: async () => png, dispose() {} }),
      }),
  });
  try {
    await host.dispatch({ type: 'open_work', directory });
    const session = host['current'];
    if (!session) throw Error('未打开作品');
    const run = (kind: string, cutId?: string) =>
      session.acp['host'].tool('export', { kind, cutId }, new AbortController().signal);
    await expect(run('video', 'clean')).resolves.toMatchObject({ preflight: { ok: true } });
    await expect(run('preflight', 'clean')).resolves.toMatchObject({ ok: true });
    await expect(run('preflight', 'transition')).resolves.toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ targetId: 'scenes/lost.ts' })]),
    });
    await expect(run('video', 'transition')).rejects.toThrow('scenes/lost.ts');
    await expect(run('preflight')).resolves.toMatchObject({ ok: false });
  } finally {
    await host.close();
  }
});
