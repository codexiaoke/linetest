import { execFileSync } from 'node:child_process';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClipSchema, type AssetRecord } from '@linetest/contracts';
import { TRANSPARENT_MEDIA_PLACEHOLDER } from '@linetest/scene-runtime';
import { applyFixture, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import { testFfmpeg } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { findVerifiedFfmpeg, type VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import * as downloads from '../../../infra/download/index.js';
import { coreDomain } from '../../../infra/ports.js';
import * as rasterizer from '../../../infra/rasterizer-port.js';
import { prepareOffscreenFrames } from '../../export/index.js';
import * as models from '../engine/portrait-matte-models.js';
import { resolvePortraitMatteFrame, resolvePortraitMatteVariant } from '../index.js';

const signal = new AbortController().signal;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);
const bytes = Buffer.from('offline-model');
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const spec = { ...models.portraitMatteModels.pphumanseg, sha256: sha256(bytes) };
const asset: AssetRecord = {
  id: 'person',
  kind: 'image',
  sha256: sha256(png),
  licenseStatus: 'owned',
  location: { kind: 'archived', path: 'assets/person.png' },
};
let directory: string;
const fetchModel = vi.fn<typeof fetch>();
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'lt-portrait-'));
  vi.stubEnv('LINETEST_CONFIG_DIR', join(directory, 'cfg'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('禁止绕过桌面模型下载通道')));
  fetchModel.mockReset().mockRejectedValue(new Error('offline'));
  vi.spyOn(downloads, 'fetchDesktopModel').mockImplementation(fetchModel);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

function fileFor(root = directory, name = asset.sha256 + '-modnet-foreground', frame = 0) {
  return join(root, '.linetest', 'cache', 'mattes', name, frame + '.png');
}

it.each(['modnet', 'pphumanseg'] as const)(
  '空缓存首次下载 %s 使用桌面模型请求，命中缓存不再联网',
  async (variant) => {
    const model = { ...models.portraitMatteModels[variant], sha256: sha256(bytes) };
    fetchModel.mockResolvedValueOnce(new Response(bytes));
    await expect(models.loadVerifiedPortraitModel(model, signal)).resolves.toEqual(bytes);
    await expect(models.loadVerifiedPortraitModel(model, signal)).resolves.toEqual(bytes);
    expect(fetchModel).toHaveBeenCalledExactlyOnceWith(
      model.mirrors[0],
      expect.objectContaining({ redirect: 'manual', signal }),
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  },
);

it('本地模型复核哈希，损坏时并发只下载一次，复用已校验字节并拒绝错误下载', async () => {
  const path = join(directory, 'cfg/models/matting', spec.filename);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'broken');
  fetchModel.mockResolvedValueOnce(new Response(bytes));
  const load = () => models.loadVerifiedPortraitModel(spec, signal);
  const [first, second] = await Promise.all([load(), load()]);
  expect(first).toBe(second);
  expect(first).toEqual(bytes);
  expect(readFileSync(path)).toEqual(bytes);
  expect(await load()).toEqual(bytes);
  expect(fetchModel).toHaveBeenCalledTimes(1);
  writeFileSync(path, 'broken-again');
  fetchModel.mockResolvedValueOnce(new Response('wrong'));
  await expect(load()).rejects.toThrow(/校验|哈希|SHA-256/);
  expect(readFileSync(path, 'utf8')).toBe('broken-again');
  expect(readdirSync(dirname(path))).toEqual([spec.filename]);
});

it('离线提示所需模型大小，不吞掉取消，不从损坏的运行时继续推理', async () => {
  for (const model of Object.values(models.portraitMatteModels)) {
    await expect(models.loadVerifiedPortraitModel(model, signal)).rejects.toThrow(
      '请联网自动下载离线人像抠像模型（约 ' + model.size,
    );
  }
  const dir = fileURLToPath(new URL('../../../../../resources/composition/', import.meta.url));
  const runtime = await models.readPortraitMatteRuntime(signal, dir);
  expect(runtime.subarray(0, 4)).toEqual(Buffer.from('0061736d', 'hex'));
  writeFileSync(join(directory, 'rten_bg.wasm'), bytes);
  await expect(models.readPortraitMatteRuntime(signal, directory)).rejects.toThrow('校验失败');
  await expect(
    resolvePortraitMatteFrame({ ...fixture().input, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

function fixture() {
  const modelLoader = vi.fn(async () => bytes);
  const dispatch = vi.fn(async (method: string, params: { imageBytes: Uint8Array }) => {
    if (method === 'computePortraitMatte') {
      return { pngBytes: Buffer.concat([png, params.imageBytes]), widthPx: 1, heightPx: 1 };
    }
  });
  const input = {
    directory,
    asset,
    signal,
    sourceFrame: 0,
    mode: 'foreground' as const,
    runtimeBytes: bytes,
    modelLoader,
    imageBytes: Uint8Array.of(42),
    mimeType: 'image/png',
    callPage: dispatch as rasterizer.OffscreenPageCaller,
  };
  return { dispatch, modelLoader, input };
}

it('同帧单飞，跨页直接命中落盘 PNG，损坏重算，切换模型再切回时不重传权重', async () => {
  const { input, dispatch, modelLoader } = fixture();
  const load = () => resolvePortraitMatteFrame(input);
  const [a, b] = await Promise.all([load(), load()]);
  expect(a.bytes).toEqual(b.bytes);
  expect(a.mimeType).toBe('image/png');
  expect(readFileSync(fileFor())).toEqual(a.bytes);
  expect(dispatch.mock.calls.map(([method]) => method)).toEqual([
    'loadPortraitMatteModel',
    'computePortraitMatte',
  ]);
  const second = fixture();
  expect(await resolvePortraitMatteFrame({ ...second.input, sourceFrame: 100 })).toEqual(a);
  expect(second.dispatch).not.toHaveBeenCalled();
  writeFileSync(fileFor(), 'not a png');
  expect(await load()).toEqual(a);
  await resolvePortraitMatteFrame({ ...input, quality: 'fast' });
  await resolvePortraitMatteFrame({ ...input, mode: 'mask' });
  expect(modelLoader).toHaveBeenCalledTimes(2);
  expect(
    dispatch.mock.calls.filter(([m]) => m === 'computePortraitMatte').map(([, v]) => v),
  ).toMatchObject([
    { variant: 'modnet' },
    { variant: 'modnet' },
    { variant: 'pphumanseg' },
    { variant: 'modnet', mode: 'mask' },
  ]);
  expect(readdirSync(dirname(fileFor()))).toEqual(['0.png']);
});

it('视频按源帧独立计算，随机顺序冷启动与顺序取帧一致，未命中才调用源帧解码器', async () => {
  expect(resolvePortraitMatteVariant('image')).toBe('modnet');
  expect(resolvePortraitMatteVariant('video')).toBe('pphumanseg');
  expect(resolvePortraitMatteVariant('image', 'fast')).toBe('pphumanseg');
  expect(resolvePortraitMatteVariant('video', 'hair')).toBe('modnet');
  const { input, modelLoader } = fixture();
  const loadImage = vi.fn(async (frame: number) => ({
    imageBytes: Uint8Array.of(frame),
    mimeType: 'image/png',
  }));
  const load = (frame: number, cached: boolean) =>
    resolvePortraitMatteFrame({
      directory: cached ? directory : undefined,
      asset: { ...asset, kind: 'video' },
      sourceFrame: frame,
      signal,
      mode: 'mask',
      modelLoader,
      callPage: input.callPage,
      runtimeBytes: bytes,
      loadImage: () => loadImage(frame),
    });
  const frames = await Promise.all([0, 1, 2].map((f) => load(f, true)));
  expect(modelLoader).toHaveBeenCalledTimes(1);
  for (const frame of [2, 0, 1]) expect(await load(frame, true)).toEqual(frames[frame]);
  expect(loadImage).toHaveBeenCalledTimes(3);
  for (const frame of [2, 0, 1]) expect(await load(frame, false)).toEqual(frames[frame]);
});

it('拒绝非 PNG 推理结果、软硬链接和目录跳转，绝不覆盖目标', async () => {
  const { input, dispatch } = fixture();
  dispatch
    .mockImplementationOnce(async () => undefined)
    .mockResolvedValueOnce({ pngBytes: bytes, widthPx: 1, heightPx: 1 });
  const load = () => resolvePortraitMatteFrame(input);
  await expect(load()).rejects.toThrow('PNG');
  const path = fileFor();
  mkdirSync(dirname(path), { recursive: true });
  const outside = join(directory, 'other.png');
  writeFileSync(outside, png);
  fixtureLink(outside, path);
  await expect(load()).rejects.toThrow(/链接/);
  rmSync(path);
  linkSync(outside, path);
  await expect(load()).rejects.toThrow('独立文件');
  rmSync(dirname(path), { recursive: true });
  fixtureLink(directory, dirname(path), 'junction');
  await expect(load()).rejects.toThrow(/链接/);
  expect(readFileSync(outside)).toEqual(png);
});

async function prepare(video?: { asset: AssetRecord; ffmpeg: VerifiedFfmpeg }, fps = 30) {
  const work = coreDomain.create('文字穿人像后', '16:9');
  mkdirSync(join(directory, 'assets'), { recursive: true });
  writeFileSync(join(directory, asset.location.path), png);
  work.assets.push(video?.asset ?? asset);
  work.fps = { numerator: fps, denominator: 1 };
  const path = 'scenes/behind.ts';
  const source = `export function renderFrame(ctx) {
    return { html:'<img src="lt-asset://person"/><h1>HELLO</h1><img src="' + ctx.asset('person', {matte:'foreground'}) + '"/>' };
  }`;
  const clip = ClipSchema.parse({
    id: 'a',
    title: 'a',
    range: { startTick: 0, endTick: 60000 },
    activeTakeId: 'v',
    takes: [
      { id: 'v', label: 'A', payload: { kind: 'custom_scene', runtime: 'html', path, props: {} } },
    ],
  });
  work.tracks = [{ id: 'main', title: '画面', kind: 'main', clips: [clip] }];
  return prepareOffscreenFrames(
    work,
    { aspectRatio: '16:9', widthPx: 320, heightPx: 180 },
    signal,
    {
      directory,
      ffmpeg: video?.ffmpeg,
      stagedSources: new Map([[path, source]]),
    },
  );
}

it.each(['inspect', 'export'] as const)(
  '离屏 %s 首次抠像通过桌面通道下载并拒绝哈希不符的权重',
  async (purpose) => {
    vi.spyOn(models, 'readPortraitMatteRuntime').mockResolvedValue(bytes);
    fetchModel.mockResolvedValueOnce(new Response('invalid model'));
    const frames = await prepare();
    const render = frames.at(0, purpose, fixture().input.callPage);
    if (purpose === 'export') await expect(render).rejects.toThrow('SHA-256');
    else expect((await render).html).toContain(TRANSPARENT_MEDIA_PLACEHOLDER);
    expect(fetchModel).toHaveBeenCalledExactlyOnceWith(
      models.portraitMatteModels.modnet.mirrors[0],
      expect.objectContaining({ redirect: 'manual', signal }),
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  },
);

it('三层 HTML 的原图和透明前景分别绑定，同一离屏页抽检和导出共用磁盘缓存', async () => {
  const { input, dispatch } = fixture();
  vi.spyOn(models, 'readPortraitMatteRuntime').mockResolvedValue(bytes);
  vi.spyOn(models, 'loadVerifiedPortraitModel').mockResolvedValue(bytes);
  const frames = await prepare();
  const result = await frames.at(8, 'export', input.callPage);
  const base = 'data:image/png;base64,' + png.toString('base64');
  const top = 'data:image/png;base64,' + Buffer.concat([png, png]).toString('base64');
  expect(result.html).toContain(base);
  expect(result.html).toContain(top);
  expect(result.html.indexOf(base)).toBeLessThan(result.html.indexOf('HELLO'));
  expect(result.html.indexOf('HELLO')).toBeLessThan(result.html.indexOf(top));
  expect(result.html).not.toContain('lt-asset:');
  expect((await frames.at(3, 'inspect', input.callPage)).html).toContain(top);
  expect(dispatch.mock.calls.filter(([m]) => m === 'computePortraitMatte')).toHaveLength(1);
});

it('抠像失败时抽检报告缺帧并透明占位，导出必须中止', async () => {
  vi.spyOn(models, 'readPortraitMatteRuntime').mockRejectedValue(new Error('抠像运行时损坏'));
  const frames = await prepare();
  const { input } = fixture();
  const inspected = await frames.at(1, 'inspect', input.callPage);
  expect(inspected.html).toContain(TRANSPARENT_MEDIA_PLACEHOLDER);
  expect(inspected.issues).toContainEqual(
    expect.objectContaining({
      kind: 'media_decode_failed',
      message: expect.stringContaining('抠像'),
    }),
  );
  await expect(frames.at(1, 'export', input.callPage)).rejects.toThrow('抠像运行时损坏');
});

it('工作台预览首次选择快速抠像时，使用桌面通道获取 PP-HumanSeg', async () => {
  const { callPage } = fixture().input;
  vi.spyOn(rasterizer, 'runWithRasterizer').mockImplementation((_view, _signal, render) =>
    render({ callPage }),
  );
  vi.spyOn(models, 'readPortraitMatteRuntime').mockResolvedValue(bytes);
  await withMediaWork(async (host, root) => {
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, asset.location.path), png);
    applyFixture(host, { type: 'register_asset', asset });
    const request = { assetId: asset.id, frameIndex: 0, matte: 'foreground', matteQuality: 'fast' };
    await expect(host.readAssetMatte(request)).rejects.toThrow('请联网自动下载');
    expect(fetchModel).toHaveBeenCalledExactlyOnceWith(
      models.portraitMatteModels.pphumanseg.mirrors[0],
      expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) }),
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

it('真实工作台只读接口拒绝未登记素材与被改写的静态图，视频缓存命中不打开解码器', async () => {
  await withMediaWork(async (host, root) => {
    const request = { assetId: asset.id, frameIndex: 7, matte: 'foreground' };
    await expect(host.readAssetMatte(request)).rejects.toThrow('已登记');
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, asset.location.path), png);
    applyFixture(host, { type: 'register_asset', asset });
    mkdirSync(dirname(fileFor(root)), { recursive: true });
    writeFileSync(fileFor(root), png);
    const result = await host.readAssetMatte(request);
    expect(result.bytes).toEqual(new Uint8Array(png));
    writeFileSync(join(root, asset.location.path), 'wrong');
    await expect(host.readAssetMatte(request)).rejects.toThrow('指纹');
    const video = {
      ...asset,
      id: 'video',
      kind: 'video',
      sha256: 'c'.repeat(64),
      location: { kind: 'archived', path: 'assets/video.mp4' },
    };
    applyFixture(host, { type: 'register_asset', asset: video });
    const path = fileFor(root, video.sha256 + '-pphumanseg-foreground-gf1', 7);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, png);
    expect(await host.readAssetMatte({ ...request, assetId: video.id })).toEqual(result);
  });
});

it.skipIf(!testFfmpeg)(
  '24 fps 原片在 30 fps 时间轴顺序导出和乱序抽检使用同一源帧，原图与前景精确对齐',
  async () => {
    const ffmpeg = await findVerifiedFfmpeg(testFfmpeg, signal);
    if (!ffmpeg) throw new Error('缺少验证过的 FFmpeg');
    const path = 'assets/test.mp4';
    const full = join(directory, path);
    mkdirSync(dirname(full), { recursive: true });
    execFileSync(ffmpeg.command, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=24:duration=1',
      '-c:v',
      'mpeg4',
      full,
    ]);
    const video: AssetRecord = {
      ...asset,
      kind: 'video',
      sha256: sha256(readFileSync(full)),
      location: { kind: 'archived', path },
    };
    const { input } = fixture();
    vi.spyOn(models, 'readPortraitMatteRuntime').mockResolvedValue(bytes);
    vi.spyOn(models, 'loadVerifiedPortraitModel').mockResolvedValue(bytes);
    const sequential = await prepare({ asset: video, ffmpeg });
    const slots = (html: string) =>
      [...html.matchAll(/src="data:image\/png;base64,([^"]+)"/g)].map((match) =>
        Buffer.from(match[1] ?? '', 'base64'),
      );
    const expected = [];
    for (const index of [0, 1, 2, 3]) {
      const [original, foreground] = slots(
        (await sequential.at(index, 'export', input.callPage)).html,
      );
      expect(original).toBeDefined();
      expect(foreground?.subarray(png.length).equals(original ?? Buffer.alloc(0))).toBe(true);
      expected.push(original);
    }
    rmSync(join(directory, '.linetest/cache/mattes'), { recursive: true });
    const random = await prepare({ asset: video, ffmpeg });
    for (const index of [3, 1, 2, 0]) {
      const [original, foreground] = slots(
        (await random.at(index, 'inspect', input.callPage)).html,
      );
      expect(original?.equals(expected[index] ?? Buffer.alloc(0))).toBe(true);
      expect(foreground?.subarray(png.length).equals(expected[index] ?? Buffer.alloc(0))).toBe(
        true,
      );
    }
    // 导出设置可以变更帧率，同一编号对应另一个时刻，不得沿用 30 fps 的抠像。
    const faster = await prepare({ asset: video, ffmpeg }, 60);
    const [original, foreground] = slots((await faster.at(3, 'export', input.callPage)).html);
    expect(original?.equals(expected[3] ?? Buffer.alloc(0))).toBe(false);
    expect(foreground?.subarray(png.length).equals(original ?? Buffer.alloc(0))).toBe(true);
  },
);
