import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipSchema, type ExportPreset } from '@linetest/contracts';
import type { OffscreenControls, SurfaceSlotDescriptor } from '../../offscreen/protocol.js';
import { EXPORT_STALL_TIMEOUT_MS, JobQueue } from '../job-queue.js';
import {
  buildFfmpegEncodeArgs,
  buildFfmpegVideoInputArgs,
  exportWorkToMp4,
  resolveVideoEncoderArgs,
  type ExportTimingReport,
} from '../media-exporter.js';
import type { FrameRasterizer } from '../offscreen-renderer.js';
import { coreDomain } from '../ports.js';

const roots: string[] = [];
function temporary() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-raw-export-')));
  roots.push(root);
  return root;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const banner = 'ffmpeg version 9.1\nconfiguration: --disable-gpl --disable-nonfree';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);

const preset: ExportPreset = {
  aspectRatio: '16:9',
  widthPx: 320,
  heightPx: 180,
  fps: { numerator: 30, denominator: 1 },
  format: 'mp4',
};

const rawFrameSize = preset.widthPx * preset.heightPx * 4;

function makeClip(
  id: string,
  payload: unknown,
  startTick: number,
  endTick: number,
  overrides = {},
) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    takes: [{ id: 'a', label: 'A', payload }],
    activeTakeId: 'a',
    ...overrides,
  });
}

function createFakeFfmpeg(
  root: string,
  options: {
    rejectRawVideo?: boolean;
    hangOnRawFinalize?: boolean;
    delayFinalizeMs?: number;
  } = {},
) {
  const executable = join(root, 'ffmpeg');
  writeFileSync(
    executable,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const png = Buffer.from(${JSON.stringify(png.toString('base64'))}, 'base64');
if (args[0] === '-version') {
  console.log(${JSON.stringify(banner)});
} else if (args.includes('lavfi')) {
  process.exitCode = 1;
} else {
  const isRaw = args.includes('rawvideo');
  const temp = args.at(-1);
  if (isRaw && ${Boolean(options.rejectRawVideo)}) {
    process.stderr.write('simulated rawvideo failure\\n');
    process.exit(1);
  }
  fs.writeFileSync(${JSON.stringify(join(root, 'last-pid'))}, String(process.pid));
  process.on('SIGTERM', () => {
    fs.writeFileSync(${JSON.stringify(join(root, 'terminated'))}, 'yes');
    process.exit(0);
  });
  let totalBytes = 0;
  process.stdin.on('data', (chunk) => {
    totalBytes += chunk.length;
  });
  process.stdin.on('end', () => {
    const finish = () => {
      const unit = isRaw ? ${rawFrameSize} : png.length;
      if (totalBytes % unit !== 0) {
        process.stderr.write('truncated frame stream: ' + totalBytes + '\\n');
        process.exit(2);
      }
      fs.writeFileSync(
        temp,
        JSON.stringify({ mode: isRaw ? 'raw-bgra' : 'png', frames: totalBytes / unit, args }),
      );
    };
    if (isRaw && ${Boolean(options.hangOnRawFinalize)}) {
      setInterval(() => {}, 1000);
      return;
    }
    const delay = ${options.delayFinalizeMs ?? 0};
    if (delay > 0) setTimeout(finish, delay);
    else finish();
  });
}
`,
    { mode: 0o700 },
  );
  return executable;
}

describe('FFmpeg 原始 BGRA 管道参数构造', () => {
  it('raw-bgra 与 png 两种模式均生成精确输入参数且保留编码与快启封装参数', () => {
    const ntscPreset: ExportPreset = {
      aspectRatio: '16:9',
      widthPx: 1920,
      heightPx: 1080,
      fps: { numerator: 24000, denominator: 1001 },
      format: 'mp4',
    };
    expect(buildFfmpegVideoInputArgs(ntscPreset, 'raw-bgra')).toEqual([
      '-f',
      'rawvideo',
      '-pix_fmt',
      'bgra',
      '-s',
      '1920x1080',
      '-r',
      '24000/1001',
      '-i',
      '-',
    ]);
    expect(buildFfmpegVideoInputArgs(ntscPreset, 'png')).toEqual([
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-r',
      '24000/1001',
      '-i',
      '-',
    ]);
    const fullArgs = buildFfmpegEncodeArgs(
      ntscPreset,
      'raw-bgra',
      [],
      ['-c:v', 'h264_videotoolbox', '-q:v', '65'],
      '/tmp/out.tmp.mp4',
    );
    expect(fullArgs).toContain('rawvideo');
    expect(fullArgs).toContain('bgra');
    expect(fullArgs).toContain('1920x1080');
    expect(fullArgs).toContain('h264_videotoolbox');
    expect(fullArgs).toContain('yuv420p');
    expect(fullArgs).toContain('+faststart');
    expect(fullArgs.at(-1)).toBe('/tmp/out.tmp.mp4');
  });
});

describe('FFmpeg 原始 BGRA 极速管线、回退、取消与看门狗', () => {
  it('原始 BGRA 路径内联挂载自定义表面、仅上传一次编译源码并按帧复写静止帧与回报计时', async () => {
    const root = temporary();
    mkdirSync(join(root, 'scenes'), { recursive: true });
    writeFileSync(
      join(root, 'scenes/anim.ts'),
      'export function renderFrame(ctx) { ctx.clear("#0f172a"); }',
    );
    const work = coreDomain.create('原始管道测试', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'anim',
        { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/anim.ts', props: {} },
        0,
        6_000,
      ),
      makeClip(
        'still',
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'c1', title: '静止', body: '重复帧' }],
          actions: [],
        },
        6_000,
        12_000,
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root);
    const rawBuf = Buffer.alloc(rawFrameSize, 0x7f);
    const loadedScenes: string[] = [];
    const callPage = vi.fn<
      (method: keyof OffscreenControls, ...args: unknown[]) => Promise<unknown>
    >(async (method, firstArg) => {
      if (method === 'loadCompiledScene') loadedScenes.push(String(firstArg));
      return undefined;
    });
    const capture = vi.fn(async () => png);
    const surfaceCalls: (readonly SurfaceSlotDescriptor[] | undefined)[] = [];
    let surfaceFrameSeq = 0;
    const captureRaw = vi.fn(async (_html: string, surfaces?: readonly SurfaceSlotDescriptor[]) => {
      surfaceCalls.push(surfaces);
      if (surfaces && surfaces.length > 0) {
        surfaceFrameSeq += 1;
        // 第 2、3 帧模拟表面像素未变化，验证复用计数准确统计。
        return { bytes: rawBuf, reused: surfaceFrameSeq > 1 };
      }
      return { bytes: rawBuf, reused: false };
    });
    let report: ExportTimingReport | undefined;
    const progress: number[] = [];
    const out = await exportWorkToMp4(
      work,
      preset,
      join(root, 'out.mp4'),
      new AbortController().signal,
      (f) => progress.push(f),
      root,
      {
        ffmpegPath,
        timingEnabled: true,
        onTiming: (r) => {
          report = r;
        },
        rasterizer: () => ({
          capture,
          captureRaw,
          callPage: callPage as NonNullable<FrameRasterizer['callPage']>,
          dispose() {},
        }),
      },
    );

    const parsed = JSON.parse(readFileSync(out, 'utf8')) as {
      mode: string;
      frames: number;
      args: string[];
    };
    expect(parsed.mode).toBe('raw-bgra');
    expect(parsed.frames).toBe(6);
    expect(parsed.args).toContain('rawvideo');
    expect(parsed.args).toContain('bgra');
    expect(capture).not.toHaveBeenCalled();
    // 3 帧表面调用（其中后 2 帧像素复用）+ 1 帧静止原语（后 2 帧 HTML 去重跳过 captureRaw）。
    expect(captureRaw).toHaveBeenCalledTimes(4);
    expect(surfaceCalls[0]?.[0]?.clipId).toBe('anim');
    expect(loadedScenes).toEqual(['scenes/anim.ts']);
    expect(callPage.mock.calls.some(([m]) => m === 'renderSurfaceFrame')).toBe(false);
    expect(progress).toHaveLength(6);
    expect(progress.at(-1)).toBe(1);
    expect(report).toMatchObject({
      pipeline: 'ffmpeg-raw-bgra',
      totalFrames: 6,
      renderedFrames: 2,
      reusedFrames: 4,
    });
    expect(report?.fallbackReason).toBeUndefined();
    expect(report?.totalMs).toBeGreaterThanOrEqual(0);
  });

  it('含隐私模糊特效的表面帧自动退回 dataURL 渲染，不影响其余帧走 raw-bgra 管道', async () => {
    const root = temporary();
    mkdirSync(join(root, 'scenes'), { recursive: true });
    writeFileSync(
      join(root, 'scenes/blur.ts'),
      'export function renderFrame(ctx) { ctx.clear("#111827"); }',
    );
    const work = coreDomain.create('模糊回退', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'blur-clip',
        { kind: 'custom_scene', runtime: 'canvas2d', path: 'scenes/blur.ts', props: {} },
        0,
        4_000,
        {
          effects: [
            {
              id: 'priv',
              kind: 'privacy',
              mode: 'blur',
              range: { startTick: 0, endTick: 2_000 },
              region: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
            },
          ],
        },
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root);
    const rawBuf = Buffer.alloc(rawFrameSize, 0x33);
    const callPage = vi.fn<
      (method: keyof OffscreenControls, ...args: unknown[]) => Promise<unknown>
    >(async (method) => {
      if (method === 'renderSurfaceFrame') return `data:image/png;base64,${png.toString('base64')}`;
      return undefined;
    });
    const captureRaw = vi.fn<
      (html: string, surfaces?: readonly SurfaceSlotDescriptor[]) => Promise<Buffer>
    >(async () => rawBuf);
    const out = await exportWorkToMp4(
      work,
      preset,
      join(root, 'blur.mp4'),
      new AbortController().signal,
      () => {},
      root,
      {
        ffmpegPath,
        rasterizer: () => ({
          capture: async () => png,
          captureRaw,
          callPage: callPage as NonNullable<FrameRasterizer['callPage']>,
          dispose() {},
        }),
      },
    );
    const parsed = JSON.parse(readFileSync(out, 'utf8')) as { mode: string; frames: number };
    expect(parsed.mode).toBe('raw-bgra');
    expect(parsed.frames).toBe(2);
    // 第 0 帧含 privacy blur 走 renderSurfaceFrame；第 1 帧无模糊走内联槽位。
    expect(callPage.mock.calls.filter(([m]) => m === 'renderSurfaceFrame')).toHaveLength(1);
    expect(captureRaw.mock.calls[0]?.[1]).toBeUndefined();
    expect(captureRaw.mock.calls[1]?.[1]?.[0]?.clipId).toBe('blur-clip');
  });

  it('raw-bgra 抓帧异常时自动回退旧 PNG 管道并记录原因，清理半截临时文件', async () => {
    const root = temporary();
    const work = coreDomain.create('抓帧回退', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'c1',
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'n1', title: '测试', body: '回退' }],
          actions: [],
        },
        0,
        6_000,
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root);
    const capture = vi.fn(async () => png);
    const captureRaw = vi.fn(async () => {
      throw new Error('离屏原始位图字节数不匹配：期望 230400，实际 100');
    });
    const dispose = vi.fn();
    let report: ExportTimingReport | undefined;
    const heartbeat = vi.fn();
    const out = await exportWorkToMp4(
      work,
      preset,
      join(root, 'fallback.mp4'),
      new AbortController().signal,
      () => {},
      root,
      {
        ffmpegPath,
        heartbeat,
        timingEnabled: true,
        onTiming: (r) => {
          report = r;
        },
        rasterizer: () => ({ capture, captureRaw, dispose }),
      },
    );
    const parsed = JSON.parse(readFileSync(out, 'utf8')) as { mode: string; frames: number };
    expect(parsed.mode).toBe('png');
    expect(parsed.frames).toBe(3);
    expect(captureRaw).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(heartbeat).toHaveBeenCalled();
    expect(report?.pipeline).toBe('ffmpeg-png');
    expect(report?.fallbackReason).toContain('离屏原始位图字节数不匹配');
    expect(report?.renderedFrames).toBe(1);
    expect(report?.reusedFrames).toBe(2);
    expect(readdirSync(root).filter((f) => f.endsWith('.tmp.mp4'))).toEqual([]);
  });

  it('FFmpeg 拒绝 rawvideo 输入时自动回退旧 PNG 管道并记录诊断原因', async () => {
    const root = temporary();
    const work = coreDomain.create('编码器回退', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'c1',
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'n1', title: '测试', body: '编码器回退' }],
          actions: [],
        },
        0,
        4_000,
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root, { rejectRawVideo: true });
    const rawBuf = Buffer.alloc(rawFrameSize, 0x11);
    let report: ExportTimingReport | undefined;
    const out = await exportWorkToMp4(
      work,
      preset,
      join(root, 'fallback-ff.mp4'),
      new AbortController().signal,
      () => {},
      root,
      {
        ffmpegPath,
        timingEnabled: true,
        onTiming: (r) => {
          report = r;
        },
        rasterizer: () => ({
          capture: async () => png,
          captureRaw: async () => rawBuf,
          dispose() {},
        }),
      },
    );
    const parsed = JSON.parse(readFileSync(out, 'utf8')) as { mode: string; frames: number };
    expect(parsed.mode).toBe('png');
    expect(parsed.frames).toBe(2);
    expect(report?.pipeline).toBe('ffmpeg-png');
    expect(report?.fallbackReason).toContain('simulated rawvideo failure');
  });

  it('取消 raw-bgra 导出时立即中止并清理子进程与临时文件，绝不回退旧管道', async () => {
    const root = temporary();
    const work = coreDomain.create('取消测试', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'c1',
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'n1', title: '取消', body: '不回退' }],
          actions: [],
        },
        0,
        4_000,
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root, { hangOnRawFinalize: true });
    const rawBuf = Buffer.alloc(rawFrameSize, 0x22);
    const ac = new AbortController();
    const capture = vi.fn(async () => png);
    const dispose = vi.fn();
    const outPath = join(root, 'cancelled.mp4');

    const pending = exportWorkToMp4(work, preset, outPath, ac.signal, () => {}, root, {
      ffmpegPath,
      rasterizer: () => ({
        capture,
        captureRaw: async () => rawBuf,
        dispose,
      }),
    });

    await vi.waitFor(() => expect(existsSync(join(root, 'last-pid'))).toBe(true), {
      timeout: 5_000,
    });
    ac.abort(new Error('用户取消导出'));
    await expect(pending).rejects.toThrow('用户取消导出');
    expect(capture).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(existsSync(outPath)).toBe(false);
    expect(readdirSync(root).filter((f) => f.endsWith('.tmp.mp4'))).toEqual([]);
  });

  it('raw-bgra 抓帧卡死 120 秒时看门狗中止任务且不触发回退', async () => {
    vi.useFakeTimers();
    const root = temporary();
    const work = coreDomain.create('卡死看门狗', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'c1',
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'n1', title: '卡死', body: '测试' }],
          actions: [],
        },
        0,
        4_000,
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root);
    const capture = vi.fn(async () => png);
    const dispose = vi.fn();
    let enteredCaptureRaw = false;
    const queue = new JobQueue(1);
    try {
      const job = queue.enqueue(
        { kind: 'export', title: 'raw 看门狗测试' },
        (signal, progress, heartbeat) =>
          exportWorkToMp4(work, preset, join(root, 'stall.mp4'), signal, progress, root, {
            ffmpegPath,
            heartbeat,
            rasterizer: () => ({
              capture,
              captureRaw: async () => {
                enteredCaptureRaw = true;
                return new Promise<Buffer>(() => {});
              },
              dispose,
            }),
          }),
        (p) => p,
        { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
      );

      // 防止假时钟推进触发 rejection 时短暂无处理句柄。
      job.result.catch(() => {});
      await vi.waitFor(() => expect(enteredCaptureRaw).toBe(true), { timeout: 10_000 });
      await vi.advanceTimersByTimeAsync(EXPORT_STALL_TIMEOUT_MS + 10);
      await expect(job.result).rejects.toThrow('导出 120 秒无进展');
      expect(capture).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      queue.close();
    }
  });

  it('raw-bgra 导出收尾阶段定期发送心跳保活且推进进度', async () => {
    const root = temporary();
    const work = coreDomain.create('心跳保活', '16:9');
    work.tracks[0]?.clips.push(
      makeClip(
        'c1',
        {
          kind: 'primitive_scene',
          objects: [{ kind: 'callout_card', id: 'n1', title: '心跳', body: '保活' }],
          actions: [],
        },
        0,
        4_000,
      ),
    );
    const ffmpegPath = createFakeFfmpeg(root, { delayFinalizeMs: 120 });
    const rawBuf = Buffer.alloc(rawFrameSize, 0x44);
    const heartbeat = vi.fn();
    const progress: number[] = [];
    const out = await exportWorkToMp4(
      work,
      preset,
      join(root, 'heartbeat.mp4'),
      new AbortController().signal,
      (f) => progress.push(f),
      root,
      {
        ffmpegPath,
        heartbeat,
        rasterizer: () => ({
          capture: async () => png,
          captureRaw: async () => rawBuf,
          dispose() {},
        }),
      },
    );
    expect(existsSync(out)).toBe(true);
    expect(progress).toEqual([0.5, 1]);
    // 准备、探测、收尾（withHeartbeat）与落盘均发送心跳。
    expect(heartbeat.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it('win32 优先探测 h264_mf 并按分辨率选择码率，试编码失败时回退 mpeg4', async () => {
    const root = temporary();
    const okFfmpeg = join(root, 'ffmpeg-mf-ok');
    const logPath = join(root, 'probe-args.json');
    writeFileSync(
      okFfmpeg,
      `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(logPath)}, JSON.stringify(args));
process.exitCode = args.includes('h264_mf') ? 0 : 1;
`,
      { mode: 0o755 },
    );
    const verifiedOk = { command: okFfmpeg, env: process.env, source: 'bundled' as const };

    const hdPreset: ExportPreset = { ...preset, widthPx: 1920, heightPx: 1080 };
    const mfArgs = await resolveVideoEncoderArgs(
      verifiedOk,
      hdPreset,
      new AbortController().signal,
      'win32',
    );
    expect(mfArgs).toEqual(['-c:v', 'h264_mf', '-b:v', '10M']);
    const recordedArgs = JSON.parse(readFileSync(logPath, 'utf8')) as string[];
    expect(recordedArgs).toContain('lavfi');
    expect(recordedArgs).toContain('h264_mf');
    expect(recordedArgs).toContain('10M');

    const uhdPreset: ExportPreset = { ...preset, widthPx: 3840, heightPx: 2160 };
    expect(
      await resolveVideoEncoderArgs(verifiedOk, uhdPreset, new AbortController().signal, 'win32'),
    ).toEqual(['-c:v', 'h264_mf', '-b:v', '24M']);

    // 模拟 Windows runner 无法创建 Media Foundation 编码会话，必须安全回退 mpeg4。
    const failFfmpeg = join(root, 'ffmpeg-mf-fail');
    writeFileSync(
      failFfmpeg,
      `#!${process.execPath}
process.exitCode = 1;
`,
      { mode: 0o755 },
    );
    const fallbackArgs = await resolveVideoEncoderArgs(
      { command: failFfmpeg, env: process.env, source: 'bundled' },
      hdPreset,
      new AbortController().signal,
      'win32',
    );
    expect(fallbackArgs).toEqual(['-c:v', 'mpeg4', '-q:v', '3']);
  });
});
