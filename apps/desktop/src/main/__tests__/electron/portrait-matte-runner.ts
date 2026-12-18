import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { app, nativeImage } from 'electron';
import { ClipSchema } from '@linetest/contracts';
import { prepareOffscreenFrames, withRasterizer } from '../../domains/export/index.js';
import { resolvePortraitMatteFrame } from '../../domains/media/index.js';
import {
  portraitMatteModels,
  readPortraitMatteRuntime,
} from '../../domains/media/engine/portrait-matte-models.js';
import { findVerifiedFfmpeg } from '../../infra/media/ffmpeg-bin.js';
import { applyFixture, withMediaWork } from '../fixtures/media-fixtures.js';
import { coreDomain } from '../../infra/ports.js';

const viewport = { aspectRatio: '16:9', widthPx: 320, heightPx: 180 } as const;
const directory = process.cwd();
const signal = new AbortController().signal;

// 合成 ONNX 夹具，opset 11 的单个 ReduceMean(rgb, axes=[1])。白色人物输出 1，蓝底输出负数。
// 即使没有下载生产权重，也通过真实 RTen、缩放、透明 PNG 编码和两次跨进程传输。
const tinyModel = Buffer.from(
  'CAc6cgolCgNyZ2ISBWFscGhhIgpSZWR1Y2VNZWFuKgsKBGF4ZXOgAQdAARIFbWF0dGVaHwoDcmdiEhgKFggBEhIKAggBCgIIAwoDEgFoCgMSAXdiIQoFYWxwaGESGAoWCAESEgoCCAEKAggBCgMSAWgKAxIBd0ICEAs=',
  'base64',
);

function silhouette() {
  const width = viewport.widthPx;
  const height = viewport.heightPx;
  const bitmap = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const head = Math.hypot(x - 160, y - 65) < 43;
      const shoulders = Math.hypot((x - 160) / 1.25, y - 170) < 80;
      bitmap.writeUInt32LE(head || shoulders ? 0xffffffff : 0xff0000ff, (y * width + x) * 4);
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG();
}

async function prepare(image: Buffer, sha256: string) {
  const work = coreDomain.create('文字穿人像后', '16:9');
  mkdirSync(join(directory, 'assets'), { recursive: true });
  writeFileSync(join(directory, 'assets/portrait.png'), image);
  work.assets.push({
    id: 'portrait',
    kind: 'image',
    sha256,
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/portrait.png' },
  });
  const path = 'scenes/portrait.ts';
  // 首帧只显示底图和红字，次帧添加同位置前景，用同一字形逐像素比较遮挡。
  const code = `export function renderFrame(ctx) {
    const top = ctx.localFrame ? '<img src="lt-asset://portrait?matte=foreground"/>' : '';
    return {
      html:'<img src="lt-asset://portrait"/><div>MMMMM</div>'+top,
      css:'img,div{position:absolute;inset:0;width:100%;height:100%;object-fit:cover} div{color:red;text-align:center;font:900 68px/180px sans-serif}'
    };
  }`;
  const clip = ClipSchema.parse({
    id: 'a',
    title: '人物',
    range: { startTick: 0, endTick: 60000 },
    activeTakeId: 't',
    takes: [
      { id: 't', label: 'a', payload: { kind: 'custom_scene', runtime: 'html', path, props: {} } },
    ],
  });
  work.tracks = [{ id: 'main', title: '主轨', kind: 'main', clips: [clip] }];
  return prepareOffscreenFrames(work, viewport, signal, {
    directory,
    stagedSources: new Map([[path, code]]),
  });
}

function bitmap(data: Uint8Array) {
  return nativeImage.createFromBuffer(Buffer.from(data)).toBitmap();
}

function compareText(before: Buffer, after: Buffer, foreground: Buffer) {
  assert.equal(before.length, 320 * 180 * 4);
  assert.equal(after.length, before.length);
  let visible = 0;
  let hidden = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== 0 || before[i + 1] !== 0 || before[i + 2] !== 255) continue;
    if (foreground[i + 3] === 0) {
      assert.equal(after.readUInt32LE(i), 0xffff0000);
      visible++;
    } else if (foreground[i + 3] === 255) {
      assert.equal(after.readUInt32LE(i), 0xffffffff);
      hidden++;
    }
  }
  assert(visible > 250 && hidden > 250, JSON.stringify({ visible, hidden }));
  console.info({ visible, hidden });
}

async function checkLayers() {
  const imageBytes = silhouette();
  const sha256 = createHash('sha256').update(imageBytes).digest('hex');
  const frames = await prepare(imageBytes, sha256);
  await withRasterizer(viewport, signal, async ({ callPage, capture }) => {
    assert(callPage);
    const input = { imageBytes, mimeType: 'image/png', mode: 'foreground' as const };
    await assert.rejects(callPage('computePortraitMatte', input), /未加载/);
    const runtime = await readPortraitMatteRuntime(signal);
    await assert.rejects(
      callPage('loadPortraitMatteModel', { variant: 'modnet', model: Uint8Array.of(0), runtime }),
    );
    const base = {
      ...input,
      asset: { sha256, kind: 'image' as const },
      sourceFrame: 0,
      directory,
      signal,
      callPage,
      modelLoader: async () => tinyModel,
    };
    const foreground = bitmap((await resolvePortraitMatteFrame(base)).bytes);
    const mask = bitmap((await resolvePortraitMatteFrame({ ...base, mode: 'mask' })).bytes);
    assert.equal(foreground.length, 320 * 180 * 4);
    assert.equal(mask.length, foreground.length);
    for (let i = 0; i < mask.length; i += 4) {
      assert.equal(mask[i], foreground[i + 3]);
      assert.equal(mask[i + 1], mask[i]);
      assert.equal(mask[i + 2], mask[i]);
      assert.equal(mask[i + 3], 255);
    }
    const before = bitmap(await capture((await frames.at(0, 'export', callPage)).html));
    const after = bitmap(await capture((await frames.at(1, 'export', callPage)).html));
    compareText(before, after, foreground);
  });
}

// 可选本地权重目录只含 pphumanseg.onnx 与 modnet.onnx。复制到隔离配置后走生产校验，不允许联网。
async function checkWeights(root: string, sample: string) {
  const dir = join(directory, 'models', 'matting');
  mkdirSync(dir, { recursive: true });
  for (const [variant, spec] of Object.entries(portraitMatteModels)) {
    copyFileSync(join(root, variant + '.onnx'), join(dir, spec.filename));
  }
  const imageBytes = readFileSync(sample);
  const sha256 = createHash('sha256').update(imageBytes).digest('hex');
  await withRasterizer(viewport, signal, async ({ callPage }) => {
    assert(callPage);
    const base = {
      asset: { sha256, kind: 'image' as const },
      signal,
      callPage,
      sourceFrame: 0,
      imageBytes,
      mimeType: 'image/jpeg',
      mode: 'foreground' as const,
    };
    const fast = await resolvePortraitMatteFrame({ ...base, quality: 'fast' });
    const hair = await resolvePortraitMatteFrame({ ...base, quality: 'hair' });
    await resolvePortraitMatteFrame({
      ...base,
      quality: 'fast',
      imageBytes: silhouette(),
      mimeType: 'image/png',
    });
    for (const [quality, expected] of [
      ['hair', hair],
      ['fast', fast],
    ] as const) {
      const repeat = await resolvePortraitMatteFrame({ ...base, quality });
      assert.deepEqual(repeat.bytes, expected.bytes);
      const data = bitmap(repeat.bytes);
      assert.equal(data.length, 1920 * 1080 * 4);
      let inside = 0;
      let outside = 0;
      for (let i = 3; i < data.length; i += 4) {
        const alpha = data[i] ?? 0;
        if (alpha > 230) inside++;
        if (alpha < 25) outside++;
      }
      assert(inside > 1000 && outside > 1000);
      console.info({ quality, inside, outside, repeat: true });
    }
  });
}

// 冷缓存下从工作台查询入口启动一次性离屏页。第二次直接读取该作品的派生帧。
async function checkWorkbench(sample: string) {
  await withMediaWork(
    async (host, root) => {
      const assets = join(root, 'assets');
      mkdirSync(assets, { recursive: true });
      copyFileSync(sample, join(assets, 'person.jpg'));
      const ffmpeg = process.env.LINETEST_FFMPEG_PATH
        ? await findVerifiedFfmpeg(process.env.LINETEST_FFMPEG_PATH, signal)
        : undefined;
      if (ffmpeg) {
        execFileSync(ffmpeg.command, [
          '-v',
          'error',
          '-loop',
          '1',
          '-i',
          sample,
          '-vf',
          'scale=480:270',
          '-t',
          '0.5',
          '-c:v',
          'mpeg4',
          join(assets, 'person.mp4'),
        ]);
      }
      for (const kind of ['image', 'video'] as const) {
        if (kind === 'video' && !ffmpeg) continue;
        const name = kind === 'image' ? 'person.jpg' : 'person.mp4';
        const sha256 = createHash('sha256')
          .update(readFileSync(join(assets, name)))
          .digest('hex');
        applyFixture(host, {
          type: 'register_asset',
          asset: {
            id: kind,
            kind,
            sha256,
            licenseStatus: 'owned',
            location: { kind: 'archived', path: 'assets/' + name },
          },
        });
        const request = { assetId: kind, frameIndex: 3, matte: 'foreground' };
        const result = await host.readAssetMatte(request);
        const expected =
          kind === 'image' ? { width: 1920, height: 1080 } : { width: 480, height: 270 };
        assert.deepEqual(
          nativeImage.createFromBuffer(Buffer.from(result.bytes)).getSize(),
          expected,
        );
        assert.deepEqual(await host.readAssetMatte(request), result);
        console.info({ workbench: kind, ...expected });
      }
    },
    { autoConnectAgent: false },
  );
}

async function run() {
  const {
    LT_TEST_RESOURCES: resources,
    LT_TEST_PORTRAIT_MODELS: weights,
    LT_TEST_SAMPLE: sample,
  } = process.env;
  assert(resources && sample);
  assert.equal(realpathSync.native(process.env.LINETEST_CONFIG_DIR ?? ''), directory);
  assert(app.getAppPath().startsWith(directory));
  symlinkSync(resources, join(app.getAppPath(), 'resources'), 'junction');
  globalThis.fetch = async () => {
    throw new Error('离线测试禁止下载');
  };
  await checkLayers();
  if (weights) {
    await checkWeights(weights, sample);
    await checkWorkbench(sample);
  }
}

app.setPath('userData', directory);
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
