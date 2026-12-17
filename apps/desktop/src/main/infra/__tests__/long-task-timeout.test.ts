import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VideoToolSchemas,
  ClipSchema,
  SpeechProfileSchema,
  type ExportPreset,
  type VideoToolOutput,
} from '@linetest/contracts';
import type { OffscreenControls } from '../../../offscreen/protocol.js';
import { buildCompactMcpToolResult } from '../../../acp-bridge/compact-tools.js';
import { AppConfigStore } from '../config/config-store.js';
import { EXPORT_STALL_TIMEOUT_MS, JobQueue } from '../job-queue.js';
import { McpSpeechClient } from '../../domains/speech/tts/mcp-speech-client.js';
import { exportWorkToMp4 } from '../../domains/export/media-exporter.js';
import type { FrameRasterizer } from '../../domains/export/offscreen-renderer.js';
import { coreDomain, unavailableFrames } from '../ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { withNarrationDrafts } from '../../domains/speech/tts/tts-service.js';
import { videoTool } from '../../agent/video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(prefix = 'linetest-timeout-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 构造合法 16-bit PCM WAV 字节，通过样本值区分不同句子指纹。 */
function syntheticWav(sample = 1): Buffer {
  const samples = 4_000;
  const size = samples * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(sample, 44 + i * 2);
  return wav;
}

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQMHAAAAEEAJGibWOuAAAAAElFTkSuQmCC',
  'base64',
);

const exportPreset: ExportPreset = {
  aspectRatio: '16:9',
  widthPx: 320,
  heightPx: 180,
  fps: { numerator: 2, denominator: 1 },
  format: 'mp4',
};

function makeNarrationClip(id: string, text: string, startTick: number) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick: startTick + 60_000 },
    activeTakeId: 't1',
    takes: [{ id: 't1', label: '脚本', payload: { kind: 'narration', text, words: [] } }],
  });
}

function createEditorWithClips(clips: ReturnType<typeof makeNarrationClip>[]) {
  const root = tempDir();
  const workDir = join(root, 'work');
  const repo = WorkRepository.create(workDir, coreDomain.create('长任务测试', '16:9'));
  cleanups.push(() => repo.close());
  const editor = new WorkEditor(
    repo,
    new SessionLog(repo.index, () => {}),
    withNarrationDrafts(coreDomain, repo.directory),
    () => {},
  );
  editor.command(clips.map((clip) => ({ type: 'add_clip' as const, trackId: 'voice', clip })));
  return { root, workDir, editor };
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

describe('导出看门狗与收尾心跳保活', () => {
  it('持续推进进度超过 120 秒的导出任务成功完成', async () => {
    vi.useFakeTimers();
    const root = tempDir();
    const workDir = join(root, 'work');
    const outPath = join(root, 'long-export.mp4');
    const host = new WorkbenchHostController({
      config: new AppConfigStore(join(root, 'cfg')),
      exportWork: async (_work, _dir, _preset, { signal, progress }) => {
        // 模拟 300 秒（5 分钟）长导出，每 30 秒推进 10% 帧进度。
        for (let step = 1; step <= 10; step++) {
          await waitAbortable(30_000, signal);
          progress?.(step / 10);
        }
        return outPath;
      },
    });
    cleanups.push(() => host.close());
    await host.dispatch({ type: 'create_work', title: '长片导出', directory: workDir });
    await host.dispatch({ type: 'start_export', preset: exportPreset, outputPath: outPath });

    await vi.advanceTimersByTimeAsync(300_000);
    expect(host.getSnapshot().jobs[0]?.state).toEqual({
      status: 'completed',
      outputPath: outPath,
    });
  });

  it('收尾阶段只有心跳、没有进度推进，长于 120 秒仍成功完成', async () => {
    vi.useFakeTimers();
    const root = tempDir();
    const workDir = join(root, 'work');
    const outPath = join(root, 'finalize-export.mp4');
    const host = new WorkbenchHostController({
      config: new AppConfigStore(join(root, 'cfg')),
      exportWork: async (_work, _dir, _preset, { signal, progress, heartbeat }) => {
        progress?.(1);
        // 模拟 200 秒的 FFmpeg 收尾封装 / loudnorm，只发心跳不推进进度。
        for (let tick = 0; tick < 20; tick++) {
          await waitAbortable(10_000, signal);
          heartbeat?.();
        }
        return outPath;
      },
    });
    cleanups.push(() => host.close());
    await host.dispatch({ type: 'create_work', title: '收尾心跳', directory: workDir });
    await host.dispatch({ type: 'start_export', preset: exportPreset, outputPath: outPath });

    await vi.advanceTimersByTimeAsync(200_000);
    expect(host.getSnapshot().jobs[0]?.state).toEqual({
      status: 'completed',
      outputPath: outPath,
    });
  });
});

describe('导出停滞', () => {
  it('连续 120 秒既无进度也无心跳时中止导出并报告「导出 120 秒无进展」', async () => {
    vi.useFakeTimers();
    const root = tempDir();
    const workDir = join(root, 'work');
    const outPath = join(root, 'stalled.mp4');
    let aborted = false;
    const host = new WorkbenchHostController({
      config: new AppConfigStore(join(root, 'cfg')),
      exportWork: async (_work, _dir, _preset, { signal, progress }) => {
        progress?.(0.13);
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return outPath;
      },
    });
    cleanups.push(() => host.close());
    await host.dispatch({ type: 'create_work', title: '卡死测试', directory: workDir });
    await host.dispatch({ type: 'start_export', preset: exportPreset, outputPath: outPath });

    await vi.advanceTimersByTimeAsync(119_999);
    expect(aborted).toBe(false);
    expect(host.getSnapshot().jobs[0]?.state.status).toBe('running');

    await vi.advanceTimersByTimeAsync(1);
    expect(aborted).toBe(true);
    expect(host.getSnapshot().jobs[0]?.state).toEqual({
      status: 'failed',
      message: '导出 120 秒无进展',
    });
  });
});

describe('离屏编码心跳', () => {
  it('exportWorkToMp4 离屏 WebCodecs 收尾耗时超过 120 秒时自动发送心跳避免误杀', async () => {
    vi.useFakeTimers();
    const root = tempDir();
    const workDir = join(root, 'work');
    const work = coreDomain.create('WebCodecs 心跳', '16:9');
    const outPath = join(workDir, 'exports/out.mp4');
    const queue = new JobQueue(1);
    cleanups.push(() => queue.close());

    const dispatch = vi.fn<
      (method: keyof OffscreenControls, ...args: unknown[]) => Promise<unknown>
    >(async (method) => {
      if (method === 'finishMp4') {
        await new Promise<void>((resolve) => setTimeout(resolve, 180_000));
        return 4;
      }
      if (method === 'readMp4Chunk') return Buffer.from('mp4!').toString('base64');
      return undefined;
    });
    const job = queue.enqueue(
      { kind: 'export', title: 'WebCodecs 收尾测试' },
      (signal, progress, heartbeat) =>
        exportWorkToMp4(work, workDir, exportPreset, {
          outputPath: outPath,
          signal,
          progress,
          ffmpegPath: join(root, 'missing-ffmpeg'),
          heartbeat,
          rasterizer: () => ({
            capture: async () => png,
            callPage: dispatch as NonNullable<FrameRasterizer['callPage']>,
            dispose() {},
          }),
        }),
      (path) => path,
      { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
    );

    // 导出前段含真实文件 I/O，假时钟推进前须先等到真正进入 finishMp4，
    // 否则 180 秒收尾定时器可能在推进之后才注册而永不触发（偶发超时）。
    await vi.waitFor(
      () => expect(dispatch.mock.calls.some(([method]) => method === 'finishMp4')).toBe(true),
      { timeout: 10_000 },
    );
    await vi.advanceTimersByTimeAsync(180_000);
    await expect(job.result).resolves.toBe(outPath);
    expect(existsSync(outPath)).toBe(true);
  });
});

function expectPartialReceipt(result: VideoToolOutput<'speak_narration'>) {
  // 返回值含失败句子、原因与剩余片段，且导演文本包含「已完成 N 句，失败 M 句：原因…」
  expect(result.failedClips).toEqual([{ clipId: 'c3', reason: expect.stringContaining('120 秒') }]);
  expect(result.message).toContain('已停止后续 1 句（c4）');
  expect(result.message).toMatch(/^已完成 2 句，失败 1 句：c3（.*120 秒.*）/);

  const mcpResult = buildCompactMcpToolResult(result);
  const directorText = mcpResult.content[0]?.type === 'text' ? mcpResult.content[0].text : '';
  expect(directorText).toContain('已完成 2 句，失败 1 句：c3');
}

function startHangingMcp(root: string) {
  const logFile = join(root, 'mcp-events.jsonl');
  const wavB64 = syntheticWav(77).toString('base64');
  const fakeMcp = join(root, 'fake-cancel-mcp.mjs');
  writeFileSync(
    fakeMcp,
    `import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const wav = Buffer.from(${JSON.stringify(wavB64)}, 'base64');
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(msg) + '\\n');
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } },
    }) + '\\n');
    return;
  }
  if (msg.method === 'tools/call') {
    const args = msg.params.arguments;
    if (args.text.includes('第一句')) {
      writeFileSync(args.output_path, wav);
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { structuredContent: { audio_path: args.output_path } },
      }) + '\\n');
    }
    // 第二句故意挂起不回复，等待宿主发送 notifications/cancelled。
  }
});
`,
    'utf8',
  );

  const client = new McpSpeechClient({
    command: process.execPath,
    args: [fakeMcp],
    toolName: 'generate_voiceover',
  });
  cleanups.push(() => client.dispose());

  return { client, logFile };
}

describe('批量配音看门狗、取消传播与部分完成', () => {
  it('第 3 句挂起超时：保留前 2 句并生成修改卡、返回失败原因、停止第 4 句、传播取消且不再写新缓存', async () => {
    vi.useFakeTimers();
    const { workDir, editor } = createEditorWithClips([
      makeNarrationClip('c1', '第一句内容。', 0),
      makeNarrationClip('c2', '第二句内容。', 60_000),
      makeNarrationClip('c3', '第三句挂起。', 120_000),
      makeNarrationClip('c4', '第四句不应调用。', 180_000),
    ]);
    const queue = new JobQueue(1);
    cleanups.push(() => queue.close());

    const receivedSignals: (AbortSignal | undefined)[] = [];
    let resolveHungLate: ((wav: Uint8Array) => void) | undefined;
    const driver = vi.fn(
      async (text: string, _voice?: string, signal?: AbortSignal): Promise<Uint8Array> => {
        receivedSignals.push(signal);
        if (text.includes('第一句')) {
          await waitAbortable(15_000, signal);
          return syntheticWav(10);
        }
        if (text.includes('第二句')) {
          await waitAbortable(15_000, signal);
          return syntheticWav(20);
        }
        // 第 3 句故意挂起不响应该信号，同时保留延迟 resolve 钩子以验证超时后绝不再写缓存。
        return new Promise<Uint8Array>((resolve) => {
          resolveHungLate = resolve;
        });
      },
    );

    const request = new AbortController();
    const pendingCall = videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'speak_narration',
      input: { synthesize: true, syncVisualTrack: false },
      request: request.signal,
      services: { speechSynthesizer: () => driver },
    });

    // 推进前两句（30s）+ 第 3 句 120s 单句超时。
    await vi.advanceTimersByTimeAsync(150_000);
    const result = VideoToolSchemas.speak_narration.output.parse(await pendingCall);

    // 前 2 句保留并生成待审修改卡
    expect(result.synthesizedClipIds).toEqual(['c1', 'c2']);
    expect(result.card.status).toBe('pending');
    expect(result.durationSecByClip).toEqual({ c1: 0.25, c2: 0.25 });
    expect(editor.repo.index.pendingCards()).toHaveLength(1);

    expectPartialReceipt(result);
    // 第 4 句及之后不再调用驱动
    expect(driver).toHaveBeenCalledTimes(3);
    expect(driver.mock.calls.map(([text]) => text)).toEqual([
      '第一句内容。',
      '第二句内容。',
      '第三句挂起。',
    ]);

    // 取消信号传到了第 3 句的驱动
    expect(receivedSignals[2]?.aborted).toBe(true);

    // 超时后即使驱动迟到返回 WAV，也绝不写入新的 .linetest/tts-cache/ 缓存文件
    const cacheDir = join(workDir, '.linetest/tts-cache');
    const wavsBeforeLate = readdirSync(cacheDir).filter((name) => name.endsWith('.wav'));
    expect(wavsBeforeLate).toHaveLength(2);
    resolveHungLate?.(syntheticWav(30));
    await Promise.resolve();
    await Promise.resolve();
    const wavsAfterLate = readdirSync(cacheDir).filter((name) => name.endsWith('.wav'));
    expect(wavsAfterLate).toEqual(wavsBeforeLate);

    // 接受部分完成的修改卡可正常落盘归档前 2 句
    editor.review(result.card.cardId, 'accept');
    expect(editor.repo.work.assets).toHaveLength(2);
  });
});

describe('批量配音持续推进', () => {
  it('批量配音持续推进超过 120 秒总时长仍可全部成功', async () => {
    vi.useFakeTimers();
    const clips = Array.from({ length: 8 }, (_, i) =>
      makeNarrationClip(`s${i + 1}`, `第${i + 1}句。`, i * 60_000),
    );
    const { editor } = createEditorWithClips(clips);
    const queue = new JobQueue(1);
    cleanups.push(() => queue.close());

    const driver = vi.fn(async (text: string, _voice?: string, signal?: AbortSignal) => {
      // 每句 25 秒，8 句合计 200 秒 > 120 秒。
      await waitAbortable(25_000, signal);
      return syntheticWav(text.charCodeAt(1));
    });

    const pendingCall = videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'speak_narration',
      input: { synthesize: true, syncVisualTrack: false },
      request: new AbortController().signal,
      services: { speechSynthesizer: () => driver },
    });

    await vi.advanceTimersByTimeAsync(200_000);
    const result = VideoToolSchemas.speak_narration.output.parse(await pendingCall);
    expect(result.synthesizedClipIds).toEqual(clips.map((c) => c.id));
    expect(result.failedClips).toBeUndefined();
    expect(driver).toHaveBeenCalledTimes(8);
  });
});

describe('HTTP 语音超时', () => {
  it('HTTP 语音驱动透传 AbortSignal，单句超时后中止在途 fetch、停止后续句子且不写新缓存', async () => {
    vi.useFakeTimers();
    const { workDir, editor } = createEditorWithClips([
      makeNarrationClip('h1', '云端第一句。', 0),
      makeNarrationClip('h2', '云端第二句挂起。', 60_000),
      makeNarrationClip('h3', '云端第三句不应发送。', 120_000),
    ]);
    const queue = new JobQueue(1);
    cleanups.push(() => queue.close());

    const fetchSignals: (AbortSignal | undefined)[] = [];
    const fakeFetch: typeof fetch = vi.fn(async (_url, init) => {
      const sig = init?.signal ?? undefined;
      fetchSignals.push(sig);
      if (fetchSignals.length === 1) {
        return new Response(new Uint8Array(syntheticWav(11)), {
          status: 200,
          headers: { 'content-type': 'audio/wav' },
        });
      }
      // 第二句请求永不返回，直至 AbortSignal 中止。
      return await new Promise<Response>((_resolve, reject) => {
        sig?.addEventListener('abort', () => reject(sig.reason), { once: true });
      });
    });

    const profile = SpeechProfileSchema.parse({
      id: 'openai-test',
      name: 'OpenAI 测试',
      driver: 'openai_compat',
      apiKey: 'sk-test-secret',
      baseUrl: 'https://tts.example.test/v1',
      voice: 'alloy',
    });

    const pendingCall = videoTool({
      editor,
      queue,
      frames: unavailableFrames,
      name: 'speak_narration',
      input: { synthesize: true, syncVisualTrack: false },
      request: new AbortController().signal,
      services: {
        narrationOptions: (_input, signal) => ({
          options: {
            profile,
            signal,
            // 令 HTTP 自身超时长于单句超时，专门验证单句取消信号传到 fetch。
            gateway: { fetch: fakeFetch, httpTimeoutMs: 300_000 },
          },
        }),
      },
    });

    await vi.advanceTimersByTimeAsync(120_000);
    const result = VideoToolSchemas.speak_narration.output.parse(await pendingCall);
    expect(result.synthesizedClipIds).toEqual(['h1']);
    expect(result.failedClips).toEqual([
      { clipId: 'h2', reason: expect.stringContaining('120 秒') },
    ]);
    expect(result.message).toContain('已停止后续 1 句（h3）');
    expect(fetchSignals).toHaveLength(2);
    expect(fetchSignals[1]?.aborted).toBe(true);
    const cacheDir = join(workDir, '.linetest/tts-cache');
    expect(readdirSync(cacheDir).filter((name) => name.endsWith('.wav'))).toHaveLength(1);
  });
});

describe('本机语音超时', () => {
  it('本地 stdio MCP 语音驱动超时时发送 notifications/cancelled、停止后续句子且不写新缓存', async () => {
    const { root, workDir, editor } = createEditorWithClips([
      makeNarrationClip('m1', '本机第一句。', 0),
      makeNarrationClip('m2', '本机第二句挂起。', 60_000),
      makeNarrationClip('m3', '本机第三句不应调用。', 120_000),
    ]);
    const queue = new JobQueue(1);
    cleanups.push(() => queue.close());

    const { client, logFile } = startHangingMcp(root);
    const result = VideoToolSchemas.speak_narration.output.parse(
      await videoTool({
        editor,
        queue,
        frames: unavailableFrames,
        name: 'speak_narration',
        input: { synthesize: true, syncVisualTrack: false },
        request: new AbortController().signal,
        services: {
          narrationSentenceTimeoutMs: 250,
          speechSynthesizer: (jobSignal) => async (text, _voice, callSignal) => {
            const active = callSignal ? AbortSignal.any([jobSignal, callSignal]) : jobSignal;
            return (await client.synthesize(text, active)).wav;
          },
        },
      }),
    );

    expect(result.synthesizedClipIds).toEqual(['m1']);
    expect(result.failedClips).toEqual([{ clipId: 'm2', reason: expect.stringContaining('超时') }]);
    expect(result.message).toContain('已停止后续 1 句（m3）');
    expect(result.message).toContain('已完成 1 句，失败 1 句：m2');

    // 等待子进程将 notifications/cancelled 落盘到日志文件。
    await vi.waitFor(() => {
      const events = readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> },
        );
      const toolCalls = events.filter((e) => e.method === 'tools/call');
      const cancels = events.filter((e) => e.method === 'notifications/cancelled');
      expect(toolCalls).toHaveLength(2);
      expect(cancels).toHaveLength(1);
      expect(cancels[0]?.params?.requestId).toBe(toolCalls[1]?.id);
    });

    // .linetest/tts-cache/ 仅包含第 1 句的 WAV 缓存，绝不因第 2/3 句新增缓存。
    const cacheDir = join(workDir, '.linetest/tts-cache');
    expect(readdirSync(cacheDir).filter((name) => name.endsWith('.wav'))).toHaveLength(1);
  });
});
