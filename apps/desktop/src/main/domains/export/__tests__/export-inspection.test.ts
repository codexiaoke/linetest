import '../../../__tests__/fixtures/node-executable.js';
import { execFileSync } from 'node:child_process';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { SessionLog, WorkRepository, WorkEditor } from '../../work/index.js';
import { AppConfigSchema, VideoToolSchemas } from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../../../acp-bridge/compact-tools.js';
import type { OffscreenControls } from '../../../../offscreen/protocol.js';
import {
  makeAnalysisVideo,
  testFfmpeg,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { applyFixture } from '../../../__tests__/fixtures/media-fixtures.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { coreDomain } from '../../../infra/ports.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { readPngSize } from '../../media/ingest/video-frame-extractor.js';
import { exportWorkToMp4 } from '../media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  type FrameRasterizer,
} from '../offscreen-renderer.js';
import {
  clip,
  createTempTracker,
  externalVideo,
  fakeFfmpeg,
  png,
  preset,
  staticScene,
} from './export-test-helpers.js';

const tracker = createTempTracker('lt-inspect-');
const temporary = () => tracker.temporary();

afterEach(() => {
  vi.unstubAllEnvs();
  tracker.cleanup();
});

function captureWork() {
  const root = temporary();
  const captures = join(root, 'assets/captures');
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
  return { root, captures, work };
}

it.each(['16:9', '9:16'] as const)(
  '按 %s 画幅和语义锚点抽帧，读取安全素材与点击轨迹并报告越界元素',
  async (aspectRatio) => {
    const { root, captures, work } = captureWork();
    const capture = vi.fn(async (html: string) => {
      expect(html).toContain('<svg');
      return png;
    });
    const dispose = vi.fn();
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
    fixtureLink(outside, join(captures, 'frame.events.json'));
    await expect(inspector.inspect(work, input, signal, root)).rejects.toThrow('链接或越界');
    expect(factory).toHaveBeenCalledTimes(1);
  },
);

it('密集动作拼图按真实帧号标百分秒', async () => {
  const { root, work } = captureWork();
  work.fps = { numerator: 60, denominator: 1 };
  const capture = vi.fn<(html: string) => Promise<Buffer>>(async () => png);
  const inspector = new OffscreenFrameInspector(() => ({ capture, dispose: vi.fn() }));
  await inspector.inspect(work, { frameIndices: [0, 1, 2] }, new AbortController().signal, root);
  const sheet = capture.mock.calls.at(-1)?.[0];
  expect(sheet).toContain('00:00.02 · #1');
  expect(sheet).toContain('00:00.03 · #2');
});

it('渲染页一直未返回时取消，立即销毁且只销毁一次', async () => {
  const abort = new AbortController();
  const dispose = vi.fn();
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

it('外部登记图片在抽检与导出时均可见，替换原件后抽检只报告缺帧', async () => {
  const root = temporary();
  const outside = join(temporary(), 'frame.png');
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
  await exportWorkToMp4(work, root, preset, {
    outputPath: join(root, 'out.mp4'),
    signal,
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
  const { work, root, path } = externalVideo(temporary(), source, readFileSync(proxy));
  const signal = new AbortController().signal;
  const ffmpeg = { command: testFfmpeg, env: process.env, source: 'env' as const };
  const bitmap = (html: string) => {
    const encoded = /data:image\/png;base64,([A-Za-z0-9+/=]+)/u.exec(html)?.[1];
    return Buffer.from(encoded ?? '', 'base64');
  };
  const original = await prepareOffscreenFrames(work, preset, signal, {
    directory: root,
    allowExternal: true,
    ffmpeg,
  });
  const exported = await original.at(0, 'export');
  expect(readPngSize(bitmap(exported.html))).toEqual({ widthPx: 96, heightPx: 64 });
  rmSync(source);
  const scenes = await prepareOffscreenFrames(work, preset, signal, {
    directory: root,
    allowExternal: false,
    ffmpeg,
  });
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
  const { work, root } = externalVideo(temporary(), source, proxy);
  const scenes = await prepareOffscreenFrames(work, preset, new AbortController().signal, {
    directory: root,
  });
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
    const { work, root, path, index } = externalVideo(temporary(), source, Buffer.from('broken'));
    if (failure === '缺失') rmSync(path);
    if (failure === '指纹不符') writeFileSync(path, 'change');
    if (failure === '原件不符') {
      index.sourceSha256 = index.sourceSha256.slice(0, 16) + '0'.repeat(48);
      writeFileSync(path.replace('.720p.mp4', '.index.json'), JSON.stringify(index));
    }
    if (failure === '越界软链') {
      rmSync(path);
      writeFileSync(source, 'broken');
      fixtureLink(source, path);
    }
    vi.stubEnv('LINETEST_FFMPEG_PATH', join(root, 'missing'));
    const capture = vi.fn<FrameRasterizer['capture']>(async () => png);
    const callPage = vi.fn(async () => {
      throw Error('无法解码');
    });
    const inspector = new OffscreenFrameInspector(() => ({ capture, callPage, dispose() {} }));
    const repo = WorkRepository.create(root, work);
    const queue = new JobQueue();
    const editor = new WorkEditor(repo, new SessionLog(repo.index, () => {}), coreDomain, () => {});
    const result = await videoTool({
      editor,
      queue,
      frames: inspector,
      name: 'preview_canvas',
      request: new AbortController().signal,
      input: { atSec: [7 / 30], aspectRatio: '16:9' },
    })
      .then((raw) => VideoToolSchemas.preview_canvas.output.options[0].parse(raw))
      .finally(() => {
        queue.close();
        repo.close();
      });
    expect(result.frames[0]).toMatchObject({ frameIndex: 7, timeSec: 7 / 30 });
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
  await exportWorkToMp4(work, root, preset, {
    outputPath: outPath,
    signal: new AbortController().signal,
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
  const root = temporary();
  const directory = join(root, 'work');
  const host = new WorkbenchHostController({ config: new AppConfigStore(join(root, 'cfg')) });
  try {
    await host.dispatch({ type: 'create_work', title: '预检', directory });
    mkdirSync(join(directory, 'scenes'), { recursive: true });
    writeFileSync(
      join(directory, 'scenes/good.ts'),
      `export function renderFrame(ctx: { localFrame: number }): string { return '<text>' + ctx.localFrame + '</text>'; }`,
    );
    writeFileSync(
      join(directory, 'scenes/bad.ts'),
      `export function renderFrame(): string { return String(Math.random()); }`,
    );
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

it('对照只读取同一作品内指纹匹配的图片，拒绝错误素材时不泄露宿主路径', async () => {
  const { root, work } = captureWork();
  const asset = work.assets[0];
  if (!asset) throw new Error('缺少夹具图片');
  const factory = vi.fn(() => ({ capture: async () => png, dispose() {} }));
  const inspector = new OffscreenFrameInspector(factory);
  const inspect = (assetId: string) =>
    inspector.inspect(
      work,
      { frameIndices: [0], compareWith: { assetId } },
      new AbortController().signal,
      root,
    );
  await expect(inspect('unknown')).rejects.toThrow(/找不到这张截图/);
  await expect(inspect(asset.id)).rejects.toThrow(
    /^读不出这张截图，文件可能损坏或被替换了。换一张截图重新导入再对照。$/,
  );
  asset.kind = 'audio';
  await expect(inspect(asset.id)).rejects.toThrow(/这个 assetId 不是图片/);
  expect(factory).not.toHaveBeenCalled();
});

it('截图对照复用单帧回执，指定窗口裁切叠加，整帧等比适配', async () => {
  const { root, work } = captureWork();
  const asset = work.assets[0];
  if (!asset) throw new Error('缺少夹具图片');
  asset.sha256 = createHash('sha256').update(png).digest('hex');
  const capture = vi.fn<(html: string) => Promise<Buffer>>().mockResolvedValue(png);
  const callPage = vi.fn(async () => ({ width: 1, height: 1, data: 'YQ==' }));
  const inspector = new OffscreenFrameInspector(() => ({
    capture,
    callPage: callPage as NonNullable<FrameRasterizer['callPage']>,
    dispose() {},
  }));
  const inspect = (region?: [number, number, number, number]) =>
    inspector.inspect(
      work,
      { frameIndices: [0], compareWith: { assetId: asset.id, region } },
      new AbortController().signal,
      root,
    );
  const result = await inspect([0.25, 0.1, 0.5, 0.8]);
  expect(result.frames[0]?.image?.data).toBe(png.toString('base64'));
  expect(result.contactSheet).toBeUndefined();
  expect(callPage).toHaveBeenCalledWith('inspectImage', png);
  const cropped = capture.mock.lastCall?.[0];
  expect(cropped).toContain('viewBox="480 108 960 864"');
  expect(cropped).toContain('preserveAspectRatio="none"');
  expect(cropped).toContain('href="#reference" opacity="0.5"');
  await inspect();
  expect(capture.mock.lastCall?.[0]).toContain(
    'preserveAspectRatio="xMidYMid meet" href="data:image/jpeg;base64,YQ=="',
  );
});
