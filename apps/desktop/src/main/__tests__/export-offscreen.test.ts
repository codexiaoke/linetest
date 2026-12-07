import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ClipSchema, WorkDocumentSchema, type ExportPreset } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import { exportWorkToMp4, verifyFfmpegLicenseBanner } from '../media-exporter.js';
import { OffscreenFrameInspector } from '../offscreen-renderer.js';
import { coreDomain } from '../ports.js';
import { WorkbenchHostController } from '../workbench-controller.js';

const roots: string[] = [];
function temporary() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-export-')));
  roots.push(root);
  return root;
}
afterEach(() => {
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
    const { frames } = await inspector.inspect(work, input, signal, root);
    const [widthPx, heightPx] = aspectRatio === '16:9' ? [1920, 1080] : [1080, 1920];
    expect(factory).toHaveBeenCalledWith({ aspectRatio, widthPx, heightPx }, signal);
    const html = capture.mock.calls[0]?.[0];
    expect(html).toContain('data:image/png;base64,' + png.toString('base64'));
    expect(html).toContain('<circle');
    expect(html).toContain(`viewBox="0 0 ${widthPx} ${heightPx}"`);
    expect(html).toContain('停顿');
    expect(capture.mock.calls[1]?.[0]).not.toContain('停顿');
    expect(capture.mock.calls[2]?.[0]).toBe(html);
    expect(frames.map((f) => f.frameIndex)).toEqual(input.frameIndices);
    expect(frames[0]?.issues).toContainEqual(
      expect.objectContaining({ kind: 'outside_safe_area', elementIds: ['note'] }),
    );
    expect(frames[0]?.image).toEqual({ mimeType: 'image/png', data: png.toString('base64') });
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
    await vi.waitFor(() =>
      expect(host.getSnapshot().jobs[0]?.state).toMatchObject({ status: 'completed' }),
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
    expect(filter).toContain('volume=-6dB');
    expect(filter).toContain('adelay=4004S:all=1');
    expect(filter?.match(/aformat=channel_layouts=stereo/g)).toHaveLength(2);
    expect(filter?.match(/aeval=/g)).toHaveLength(1);
    expect(filter).toContain('val(ch)*(1-' + (1 - 10 ** (-10 / 20)));
    expect(filter).toContain('clip((t-(' + 5005 / 60000 + '))/0.04,0,1)');
    expect(filter).toContain('clip((t-(' + 10010 / 60000 + '))/0.16,0,1)');
    expect(result.args.at(-1)).toContain('/.' + basename(state.outputPath) + '.');
    expect(result.args.at(-1)).toMatch(/\.tmp\.mp4$/);
    expect(readdirSync(join(directory, 'exports'))).toEqual([basename(state.outputPath)]);
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});

it('cancel_job 终止已写入临时文件的子进程，目标从未出现', async () => {
  const root = temporary();
  const { host, directory, path } = await startExport(root, true);
  try {
    await vi.waitFor(() => expect(existsSync(join(root, 'pid'))).toBe(true));
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(join(directory, 'exports'))).toEqual([
      expect.stringMatching(/^\.cancel\.mp4\..+\.tmp\.mp4$/),
    ]);
    const job = host.getSnapshot().jobs[0];
    if (!job) throw new Error('缺少任务');
    await host.dispatch({ type: 'cancel_job', jobId: job.id });
    expect(host.getSnapshot().jobs[0]?.state.status).toBe('cancelled');
    await vi.waitFor(() => expect(readdirSync(join(directory, 'exports'))).toEqual([]));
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

it('外部登记图片只在用户主动导出时送入离屏页，ACP 质检不读取外部字节', async () => {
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
  expect(capture.mock.calls[0]?.[0]).not.toContain(png.toString('base64'));
  capture.mockClear();
  await exportWorkToMp4(work, preset, join(root, 'out.mp4'), signal, () => {}, root, {
    ffmpegPath: fakeFfmpeg(root, false),
    rasterizer: factory,
  });
  expect(capture.mock.calls[0]?.[0]).toContain('data:image/png;base64,' + png.toString('base64'));
});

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
    await host.dispatch({
      type: 'command',
      command: {
        type: 'register_asset',
        asset: {
          id: 'missing-pic',
          sha256: '2'.repeat(64),
          kind: 'image',
          licenseStatus: 'unconfirmed',
          location: { kind: 'archived', path: 'assets/missing.png' },
        },
      },
    });
    await host.dispatch({
      type: 'command',
      command: {
        type: 'add_clip',
        trackId: 'main',
        clip: clip('c1', { kind: 'custom_scene', path: 'scenes/good.ts', props: {} }, 0, 30000),
      },
    });
    await host.dispatch({
      type: 'command',
      command: {
        type: 'add_clip',
        trackId: 'main',
        clip: clip('c2', { kind: 'media', assetId: 'missing-pic' }, 30000, 60000),
      },
    });
    const compiled = await host.readCustomScene('scenes/good.ts');
    expect(compiled).toContain('renderFrame');
    await expect(host.readCustomScene('scenes/bad.ts')).rejects.toThrow('未在当前作品中引用');

    await host.dispatch({
      type: 'command',
      command: {
        type: 'add_clip',
        trackId: 'main',
        clip: clip('c3', { kind: 'custom_scene', path: 'scenes/bad.ts', props: {} }, 60000, 90000),
      },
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
