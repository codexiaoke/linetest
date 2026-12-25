import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { ClipSchema, TransitionSpecSchema, type WorkDocument } from '@linetest/contracts';
import { collectCourseUsedBgm } from '../../agent/video-tools/read/course-bgm.js';
import { verifyExportArtifact } from '../../domains/export/export-verify.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import {
  OffscreenFrameInspector,
  prepareOffscreenFrames,
  withRasterizer,
} from '../../domains/export/offscreen-renderer.js';
import { CourseService } from '../../domains/work/index.js';
import { coreDomain } from '../../infra/ports.js';
import { sha256 } from '../../infra/media/scene-files.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { withMediaWork } from '../fixtures/media-fixtures.js';
import { removeProcessFixture } from '../fixtures/process-directory.js';

const ffmpeg = process.env.LINETEST_FFMPEG_PATH;
const outDir = process.env.LT_CRAFT_OUT_DIR;

function pcmMonoWav(sampleRate: number, seconds: number, sampleAt: (i: number) => number): Buffer {
  const count = Math.round(sampleRate * seconds);
  const header = Buffer.alloc(44);
  const data = Buffer.alloc(count * 2);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  for (let i = 0; i < count; i++) {
    const v = Math.max(-1, Math.min(1, sampleAt(i)));
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return Buffer.concat([header, data]);
}

function channelRms(pcm: Float32Array, startFrame: number, endFrame: number) {
  let l = 0;
  let r = 0;
  const count = Math.max(1, endFrame - startFrame);
  for (let i = startFrame; i < endFrame; i++) {
    const lv = pcm[i * 2] ?? 0;
    const rv = pcm[i * 2 + 1] ?? 0;
    l += lv * lv;
    r += rv * rv;
  }
  return { left: Math.sqrt(l / count), right: Math.sqrt(r / count) };
}

function writeCraftScenes(directory: string) {
  mkdirSync(join(directory, 'scenes'), { recursive: true });
  writeFileSync(
    join(directory, 'scenes/s1.ts'),
    `export function renderFrame(ctx) {
      const m = ctx.motion;
      const offsets = m.rowOffsets([[100, 220], [180, 300], [260, 380]], 18, { center: 320, limits: [40, 600] });
      const slot = m.exchangeSlot(ctx.progress, 90, 150, { cutAt: 0.45, clearance: 16 });
      const line = m.textLineSlots([80, slot.width, 80], 320, 14, [40, 600]);
      const bass = ctx.audio.energy('bass');
      const flex = ctx.audio.flex('bass', { hz: 6.5, damping: 0.62 });
      const pulse = 1 + Math.max(0, flex) * 0.25;
      const cards = offsets.map((dx, i) => {
        const left = 100 + i * 80 + dx;
        return '<div class="pill" style="left:' + left.toFixed(1) + 'px;transform:scale(' + pulse.toFixed(3) + ')">B' + (i + 1) + '</div>';
      }).join('');
      const badge = '<div class="line" style="left:' + line[1].left.toFixed(1) + 'px;width:' + line[1].width.toFixed(1) + 'px">' + (slot.switched ? 'NEW ' + bass.toFixed(2) : 'OLD') + '</div>';
      return {
        html: '<div class="stage">' + cards + badge + '</div>',
        css: '.stage{width:100%;height:100%;position:relative;background:#0f172a;color:#f8fafc;font:700 20px sans-serif}.pill{position:absolute;top:72px;width:120px;height:68px;border-radius:12px;background:#38bdf8;color:#0f172a;display:grid;place-items:center}.line{position:absolute;top:210px;height:52px;border-radius:10px;background:#f59e0b;color:#0f172a;display:grid;place-items:center}',
      };
    }`,
  );
  writeFileSync(
    join(directory, 'scenes/s2.ts'),
    `export function renderFrame(ctx) {
      const m = ctx.motion;
      const pose = m.fitPose([[0, 0], [100, 0]], [[180 + ctx.progress * 80, 140], [320 + ctx.progress * 80, 165]]);
      const pt = m.applyPose(pose, [50, 35]);
      const flex = ctx.audio.flex('full', { hz: 5, damping: 0.7 });
      const r = 44 + Math.max(0, flex) * 28;
      return {
        html: '<div class="stage"><div class="dot" style="left:' + (pt[0] - r).toFixed(1) + 'px;top:' + (pt[1] - r).toFixed(1) + 'px;width:' + (r * 2).toFixed(1) + 'px;height:' + (r * 2).toFixed(1) + 'px">POSE</div></div>',
        css: '.stage{width:100%;height:100%;position:relative;background:#1e1b4b;color:#fff;font:700 18px sans-serif}.dot{position:absolute;border-radius:999px;background:#ec4899;display:grid;place-items:center}',
      };
    }`,
  );
  writeFileSync(
    join(directory, 'scenes/s3.ts'),
    `export function renderFrame(ctx) {
      const shift = Math.round(ctx.progress * 60);
      return {
        html: '<div class="stage"><div class="card" style="transform:translateX(' + shift + 'px)">SPLIT SEAM</div></div>',
        css: '.stage{width:100%;height:100%;display:grid;place-items:center;background:#064e3b;color:#ecfdf5;font:800 32px sans-serif}.card{padding:24px 40px;border:4px solid #34d399;border-radius:16px}',
      };
    }`,
  );
  writeFileSync(
    join(directory, 'scenes/s4.ts'),
    `export function renderFrame(ctx) {
      const lift = Math.round((1 - ctx.progress) * 40);
      return {
        html: '<div class="stage"><div class="card" style="transform:translateY(' + lift + 'px)">MOVING BANDS</div></div>',
        css: '.stage{width:100%;height:100%;display:grid;place-items:center;background:#7c2d12;color:#ffedd5;font:800 32px sans-serif}.card{padding:24px 40px;border:4px solid #fb923c;border-radius:16px}',
      };
    }`,
  );
}

function buildCraftWork(directory: string): WorkDocument {
  writeCraftScenes(directory);
  mkdirSync(join(directory, 'assets'), { recursive: true });
  const rate = 48_000;
  // 2.4 秒低频节拍底乐，带尾段自然淡出，驱动前两镜 ctx.audio 响应。
  const bgmBytes = pcmMonoWav(rate, 2.4, (i) => {
    const t = i / rate;
    const beat = Math.exp(-((t % 0.4) * 14));
    const fadeOut = t > 2.15 ? Math.max(0, (2.4 - t) / 0.25) : 1;
    return 0.45 * fadeOut * beat * Math.sin(2 * Math.PI * 82 * t);
  });
  // 1.2 秒 440 Hz 音效，放在 2.6s..3.8s 独立窗口，方便实测 MP4 立体声扫频声像并留足 0.2s 静音尾段。
  const sfxBytes = pcmMonoWav(rate, 1.2, (i) => 0.45 * Math.sin((2 * Math.PI * 440 * i) / rate));
  writeFileSync(join(directory, 'assets/bgm.wav'), bgmBytes);
  writeFileSync(join(directory, 'assets/sfx.wav'), sfxBytes);

  const work = coreDomain.create('工艺功能验收', '16:9');
  work.assets.push(
    {
      id: 'bgm-asset',
      sha256: sha256(bgmBytes),
      kind: 'audio',
      location: { kind: 'archived', path: 'assets/bgm.wav' },
      licenseStatus: 'owned',
      durationTicks: 144_000,
    },
    {
      id: 'sfx-asset',
      sha256: sha256(sfxBytes),
      kind: 'audio',
      location: { kind: 'archived', path: 'assets/sfx.wav' },
      licenseStatus: 'owned',
      durationTicks: 72_000,
    },
  );
  const main = work.tracks[0];
  assert(main);
  for (let i = 0; i < 4; i++) {
    main.clips.push(
      ClipSchema.parse({
        id: `s${i + 1}`,
        title: `镜头 ${i + 1}`,
        range: { startTick: i * 60_000, endTick: (i + 1) * 60_000 },
        activeTakeId: `t${i + 1}`,
        takes: [
          {
            id: `t${i + 1}`,
            label: `镜头 ${i + 1}`,
            payload: { kind: 'custom_scene', path: `scenes/s${i + 1}.ts`, runtime: 'html' },
          },
        ],
      }),
    );
  }
  work.transitions.push(
    TransitionSpecSchema.parse({
      id: 'tr-1',
      fromClipId: 's1',
      toClipId: 's2',
      kind: 'coarse_cut',
      durationTicks: 24_000,
    }),
    TransitionSpecSchema.parse({
      id: 'tr-2',
      fromClipId: 's2',
      toClipId: 's3',
      kind: 'split_seam',
      durationTicks: 24_000,
    }),
    TransitionSpecSchema.parse({
      id: 'tr-3',
      fromClipId: 's3',
      toClipId: 's4',
      kind: 'moving_bands',
      durationTicks: 24_000,
    }),
  );
  work.tracks.push({
    id: 'audio-craft',
    kind: 'audio',
    title: '声音工艺',
    clips: [
      ClipSchema.parse({
        id: 'bgm-clip',
        title: '节拍底乐',
        range: { startTick: 0, endTick: 144_000 },
        activeTakeId: 'tb',
        takes: [
          {
            id: 'tb',
            label: '底乐',
            payload: { kind: 'media', stream: 'audio', assetId: 'bgm-asset' },
          },
        ],
      }),
      ClipSchema.parse({
        id: 'sfx-clip',
        title: '声像扫频',
        range: { startTick: 156_000, endTick: 228_000 },
        activeTakeId: 'ts',
        takes: [
          {
            id: 'ts',
            label: '声像扫频',
            payload: { kind: 'media', stream: 'audio', assetId: 'sfx-asset' },
          },
        ],
        effects: [
          {
            id: 'g-pan',
            kind: 'gain',
            gainDb: -2,
            fadeInTicks: 3_000,
            fadeOutTicks: 9_000,
            pan: [-0.95, 0.95],
            range: { startTick: 0, endTick: 72_000 },
          },
        ],
      }),
    ],
  });
  return work;
}

async function runExportCraftScenario() {
  assert(ffmpeg, '缺少 LINETEST_FFMPEG_PATH');
  const dir = mkdtempSync(join(tmpdir(), 'lt-craft-export-'));
  try {
    const work = buildCraftWork(dir);
    const signal = new AbortController().signal;
    const viewport = { aspectRatio: '16:9', widthPx: 640, heightPx: 360 } as const;
    const ffmpegBin = { command: ffmpeg, env: process.env, source: 'env' as const };

    // 1. 验证真实 Chromium 下 ctx.audio + ctx.motion 跨帧跳回逐字节确定性，并导出关键转场抽帧。
    const scenes = await prepareOffscreenFrames(work, viewport, signal, {
      directory: dir,
      ffmpeg: ffmpegBin,
    });
    assert(scenes.prepared.audioEnvelope, '使用 ctx.audio 的作品必须固化音频包络');
    await withRasterizer(viewport, signal, async (raster) => {
      const f15a = await raster.capture((await scenes.at(15, 'inspect', raster.callPage)).html);
      const f35 = await raster.capture((await scenes.at(35, 'inspect', raster.callPage)).html);
      const f66 = await raster.capture((await scenes.at(66, 'inspect', raster.callPage)).html);
      const f96 = await raster.capture((await scenes.at(96, 'inspect', raster.callPage)).html);
      const f15b = await raster.capture((await scenes.at(15, 'inspect', raster.callPage)).html);
      assert(f15a.equals(f15b), '跳帧后重绘第 15 帧像素必须逐字节一致');
      if (outDir) {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, 'frame-15-primitives.png'), f15a);
        writeFileSync(join(outDir, 'frame-35-coarse-cut.png'), f35);
        writeFileSync(join(outDir, 'frame-66-split-seam.png'), f66);
        writeFileSync(join(outDir, 'frame-96-moving-bands.png'), f96);
      }
    });

    // 2. 真实导出 MP4 并做全链路色彩、响度、相位、片尾与声像实测。
    const mp4Path = join(dir, 'exports', 'craft.mp4');
    await exportWorkToMp4(
      work,
      dir,
      {
        aspectRatio: '16:9',
        widthPx: 640,
        heightPx: 360,
        fps: { numerator: 30, denominator: 1 },
        format: 'mp4',
        normalizeLoudness: true,
        targetLufs: -16,
      },
      { outputPath: mp4Path, signal, ffmpegPath: ffmpeg, progress: () => {} },
    );
    if (outDir) copyFileSync(mp4Path, join(outDir, 'craft.mp4'));

    const verified = await verifyExportArtifact(mp4Path, {
      ffmpegPath: ffmpeg,
      signal,
      checkTailDecay: true,
    });
    assert(verified, 'verifyExportArtifact 返回空结果');
    assert.equal(verified.ok, true, `导出核验失败：${JSON.stringify(verified)}`);
    assert.equal(verified.colorTagsOk, true, `Rec.709 标记缺失：${JSON.stringify(verified)}`);
    assert(
      verified.monoFoldDropDb !== undefined && verified.monoFoldDropDb < 3,
      `异常单声道折合衰减：${verified.monoFoldDropDb}`,
    );
    assert(
      verified.tailPeakDb !== undefined && verified.tailPeakDb < -20,
      `片尾未自然淡出：${verified.tailPeakDb}`,
    );

    const ffprobe = join(dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    const probe = JSON.parse(
      execFileSync(
        ffprobe,
        ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', mp4Path],
        { encoding: 'utf8' },
      ),
    ) as { streams: Array<Record<string, unknown>> };
    const vStream = probe.streams[0];
    assert.equal(vStream?.color_space, 'bt709');
    assert.equal(vStream?.color_primaries, 'bt709');
    assert.equal(vStream?.color_transfer, 'bt709');
    assert.equal(vStream?.color_range, 'tv');
    if (vStream?.codec_name === 'h264') {
      const trace = spawnSync(
        ffmpeg,
        [
          '-v',
          'info',
          '-i',
          mp4Path,
          '-c:v',
          'copy',
          '-bsf:v',
          'trace_headers',
          '-frames:v',
          '1',
          '-f',
          'null',
          '-',
        ],
        { encoding: 'utf8' },
      );
      assert.match(trace.stderr, /colour_primaries\s+[01]+\s+=\s+1/);
      assert.match(trace.stderr, /transfer_characteristics\s+[01]+\s+=\s+1/);
      assert.match(trace.stderr, /matrix_coefficients\s+[01]+\s+=\s+1/);
      assert.match(trace.stderr, /video_full_range_flag\s+[01]+\s+=\s+0/);
    }

    // 3. 解码真实导出 MP4 的 AAC 音频，核实 2.65s..2.85s 偏左、3.45s..3.65s 偏右。
    const pcmBuf = execFileSync(
      ffmpeg,
      ['-v', 'error', '-i', mp4Path, '-vn', '-ac', '2', '-ar', '48000', '-f', 'f32le', 'pipe:1'],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const pcm = new Float32Array(
      pcmBuf.buffer,
      pcmBuf.byteOffset,
      Math.floor(pcmBuf.byteLength / 4),
    );
    const head = channelRms(pcm, Math.round(2.66 * 48_000), Math.round(2.8 * 48_000));
    const tail = channelRms(pcm, Math.round(3.6 * 48_000), Math.round(3.74 * 48_000));
    assert(head.left > head.right * 3, `音效起点未偏左：L=${head.left}, R=${head.right}`);
    assert(tail.right > tail.left * 3, `音效尾段未偏右：L=${tail.left}, R=${tail.right}`);
  } finally {
    removeProcessFixture(dir);
  }
}

async function checkRealMotionInspection() {
  const dir = mkdtempSync(join(tmpdir(), 'lt-craft-motion-'));
  try {
    mkdirSync(join(dir, 'scenes'), { recursive: true });
    writeFileSync(
      join(dir, 'scenes/flash-lull.ts'),
      `export function renderFrame(ctx) {
        const active = ctx.timeSec < 0.9;
        const barPct = active ? (ctx.timeSec / 0.9) * 75 : 75;
        const flash = ctx.localFrame === 45;
        return {
          html: '<div class="s"><div class="bar" style="left:' + barPct.toFixed(2) + '%"></div>' + (flash ? '<div class="dot"></div>' : '') + '</div>',
          css: '.s{width:100%;height:100%;position:relative;background:#111}.bar{position:absolute;top:0;width:16%;height:100%;background:#38bdf8}.dot{position:absolute;left:4%;top:4%;width:16%;height:16%;background:#ffffff}',
        };
      }`,
    );
    const work = coreDomain.create('闪断与冷场', '16:9');
    work.tracks[0]?.clips.push(
      ClipSchema.parse({
        id: 'c1',
        title: '闪断冷场测试',
        range: { startTick: 0, endTick: 180_000 },
        activeTakeId: 't1',
        takes: [
          {
            id: 't1',
            label: '默认',
            payload: { kind: 'custom_scene', path: 'scenes/flash-lull.ts', runtime: 'html' },
          },
        ],
      }),
    );
    const inspector = new OffscreenFrameInspector();
    const motion = await inspector.inspectMotion(
      work,
      { aspectRatio: '16:9', directory: dir, startFrame: 0, endFrame: 90 },
      new AbortController().signal,
    );
    assert(
      (motion.localFlashes?.length ?? 0) >= 1,
      `未捕获第 45 帧局部单帧闪断：${JSON.stringify(motion)}`,
    );
    assert(
      motion.localFlashes?.some((f) => Math.abs(f.atSec - 1.5) < 0.08),
      `闪断时刻不准确：${JSON.stringify(motion.localFlashes)}`,
    );
    assert(
      (motion.pacing?.lulls.length ?? 0) >= 1,
      `未捕获 1.0s–2.8s 静态冷场：${JSON.stringify(motion.pacing)}`,
    );
  } finally {
    removeProcessFixture(dir);
  }
}

async function openWorkbenchWindow(host: WorkbenchHostController) {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    show: false,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  const page = win.webContents;
  ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
  ipcMain.handle('workbench:dispatch', (_, raw: unknown) => host.dispatch(raw));
  const stop = host.subscribe((snapshot) => page.send('workbench:changed', snapshot));
  const run = (expr: string): Promise<unknown> => page.executeJavaScript(expr);
  async function wait(expr: string) {
    for (let i = 0; i < 200; i++) {
      if (await run(expr)) return;
      await delay(25);
    }
    throw new Error('等待超时: ' + expr);
  }
  await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
  return {
    run,
    wait,
    close() {
      stop();
      ipcMain.removeHandler('workbench:snapshot');
      ipcMain.removeHandler('workbench:dispatch');
      win.destroy();
    },
  };
}

async function checkWorkbenchUiAndCourseBgm() {
  await withMediaWork(async (host) => {
    // 放入一个片段脱离空工作台欢迎态，触发真实 PreviewMonitor 与走带条挂载。
    await host.dispatch({ type: 'insert_bgm_preset', presetId: 'minimal_focus' });
    const ui = await openWorkbenchWindow(host);
    try {
      await ui.wait(
        `document.querySelector('[aria-label="手机外放监听"]')?.getAttribute('aria-pressed')==='false'`,
      );
      await ui.run(`document.querySelector('[aria-label="手机外放监听"]')?.click()`);
      await ui.wait(
        `document.querySelector('[aria-label="手机外放监听"]')?.getAttribute('aria-pressed')==='true'`,
      );
      await ui.run(`document.querySelector('[aria-label="手机外放监听"]')?.click()`);
      await ui.wait(
        `document.querySelector('[aria-label="手机外放监听"]')?.getAttribute('aria-pressed')==='false'`,
      );

      await ui.run(
        `document.querySelector('[aria-controls="resource-drawer"][aria-label="转场"]')?.click()`,
      );
      for (const [kind, label] of [
        ['coarse_cut', '像素粗切'],
        ['split_seam', '中缝劈开'],
        ['moving_bands', '百叶错峰'],
      ] as const) {
        await ui.wait(
          `(() => { const el = document.querySelector('[data-kind="${kind}"]'); return Boolean(el && el.textContent?.includes(${JSON.stringify(label)}) && el.querySelector('svg')); })()`,
        );
      }
    } finally {
      ui.close();
    }

    const courseDir = mkdtempSync(join(tmpdir(), 'lt-electron-course-'));
    try {
      const course = new CourseService();
      course.createCourse(courseDir, { title: '实战课程' });
      const ep1 = course.createEpisode({ title: '第 1 课', relativeDir: '01-ep1' });
      const ep2 = course.createEpisode({ title: '第 2 课', relativeDir: '02-ep2' });
      const ep1Dir = course.resolveEpisodeDirectory(ep1.id);
      const ep2Dir = course.resolveEpisodeDirectory(ep2.id);
      course.closeCourse();
      await host.dispatch({ type: 'open_work', directory: ep1Dir });
      await host.dispatch({ type: 'insert_bgm_preset', presetId: 'pulse_investigation' });
      assert.deepEqual(collectCourseUsedBgm(ep1Dir), []);
      assert.deepEqual(collectCourseUsedBgm(ep2Dir), [
        { episodeTitle: '第 1 课', presetId: 'pulse_investigation', title: '悬疑推理脉冲' },
      ]);
    } finally {
      removeProcessFixture(courseDir);
    }
  });
}

app.setPath('userData', process.cwd());
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(() =>
    process.env.LT_SCENARIO === 'export-craft'
      ? runExportCraftScenario()
      : checkRealMotionInspection().then(() => checkWorkbenchUiAndCourseBgm()),
  )
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
