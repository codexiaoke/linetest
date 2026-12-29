import { existsSync, realpathSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VideoToolSchemas,
  ClipSchema,
  TICKS_PER_SECOND,
  type VideoToolOutput,
} from '@linetest/contracts';
import { AcpPolicy } from '../../infra/acp-policy.js';
import {
  AGENT_PREVIEW_DIR,
  MAX_AGENT_PREVIEW_FILES,
  writeAgentPreviewImage,
} from '../session/agent-preview.js';
import { OffscreenFrameInspector } from '../../domains/export/index.js';
import { extractQualitySignals } from '../runtime/quality-signals.js';
import { stripToolOutputImages } from '../acp/acp-stream-utils.js';
import { JobQueue } from '../../infra/job-queue.js';
import { sliceAudioInputsForWindow } from '../../domains/export/media-exporter.js';
import type { FrameInspectorPort } from '../../infra/ports.js';
import { coreDomain } from '../../infra/ports.js';
import { SessionLog } from '../../domains/work/storage/session-log.js';
import { videoTool, type VideoToolServices } from '../video-tools/video-tools.js';
import { WorkEditor } from '../../domains/work/editor/work-editor.js';
import { WorkRepository } from '../../domains/work/storage/work-repository.js';

const dirs: string[] = [];
const repos: WorkRepository[] = [];

function createTestWork(fps = { numerator: 30, denominator: 1 }, addTail = false) {
  const dir = mkdtempSync(join(tmpdir(), 'lt-agent-preview-'));
  dirs.push(dir);
  const work = coreDomain.create('动态审片测试', '16:9');
  work.fps = fps;
  const mainTrack = work.tracks.find((t) => t.kind === 'main');
  const voiceTrack = work.tracks.find((t) => t.kind === 'voice');
  if (!mainTrack || !voiceTrack) throw new Error('缺少轨道');

  mainTrack.clips.push(
    ClipSchema.parse({
      id: 'scene-1',
      title: '片头芯片',
      range: { startTick: 0, endTick: 3 * TICKS_PER_SECOND },
      activeTakeId: 't-v2',
      takes: [
        {
          id: 't-v1',
          label: '初稿',
          payload: {
            kind: 'primitive_scene',
            objects: [{ id: 'card-1', kind: 'callout_card', title: '旧标题', body: '旧正文' }],
            actions: [],
          },
        },
        {
          id: 't-v2',
          label: '放大标题',
          payload: {
            kind: 'primitive_scene',
            objects: [{ id: 'card-1', kind: 'callout_card', title: '新标题', body: '新正文' }],
            actions: [],
          },
        },
      ],
    }),
    ClipSchema.parse({
      id: 'scene-2',
      title: '数据对照',
      range: { startTick: 3 * TICKS_PER_SECOND, endTick: 7 * TICKS_PER_SECOND },
      activeTakeId: 't-chart',
      takes: [
        {
          id: 't-chart',
          label: '图表版',
          payload: {
            kind: 'primitive_scene',
            objects: [
              {
                id: 'chart-1',
                kind: 'data_chart',
                chartType: 'bar',
                title: '延迟对比',
                items: [{ id: 'a', label: 'A100', value: 6.87 }],
              },
            ],
            actions: [],
          },
        },
      ],
    }),
  );

  if (addTail) {
    mainTrack.clips.push(
      ClipSchema.parse({
        ...mainTrack.clips[1],
        id: 'scene-3',
        range: { startTick: 7 * TICKS_PER_SECOND, endTick: 8 * TICKS_PER_SECOND },
      }),
    );
  }

  voiceTrack.clips.push(
    ClipSchema.parse({
      id: 'voice-1',
      title: '第一句旁白',
      range: { startTick: 0, endTick: 3 * TICKS_PER_SECOND },
      activeTakeId: 'vt1',
      takes: [
        {
          id: 'vt1',
          label: '普通话',
          payload: {
            kind: 'narration',
            text: '模型吐字慢，芯片却在等数据。',
            words: [
              { id: 'w1', text: '模型', startTick: 0, endTick: 30000 },
              { id: 'w2', text: '芯片', startTick: 30000, endTick: 60000 },
              { id: 'w3', text: '数据', startTick: 60000, endTick: 90000 },
            ],
          },
        },
      ],
    }),
  );

  const repo = WorkRepository.create(dir, work);
  repos.push(repo);
  const log = new SessionLog(repo.index, () => {});
  const editor = new WorkEditor(repo, log, coreDomain, () => {});
  const queue = new JobQueue();
  return { dir, editor, queue };
}

afterEach(() => {
  for (const repo of repos.splice(0)) repo.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('P1 精简大纲、按需片段检查与动态看片工具', () => {
  it('inspect_work 附带轻摘要，inspect_work 默认省去历史版本与逐词数组', async () => {
    const { editor, queue } = createTestWork();
    const inspector: FrameInspectorPort = { inspect: vi.fn() };
    const signal = new AbortController().signal;

    const outline = VideoToolSchemas.inspect_work.output.shape.outline.unwrap().parse(
      VideoToolSchemas.inspect_work.output.parse(
        await videoTool({
          editor,
          queue,
          frames: inspector,
          name: 'inspect_work',
          input: {},
          request: signal,
        }),
      ).outline,
    );
    const mainClips = outline.tracks.find((t) => t.kind === 'main')?.clips ?? [];
    expect(mainClips[0]).toMatchObject({
      id: 'scene-1',
      kind: 'primitive_scene',
      activeTakeLabel: '放大标题',
      takeCount: 2,
      preview: 'callout_card',
    });
    const voiceClips = outline.tracks.find((t) => t.kind === 'voice')?.clips ?? [];
    expect(voiceClips[0]).toMatchObject({
      id: 'voice-1',
      kind: 'narration',
      preview: '模型吐字慢，芯片却在等数据。',
    });

    const compactMain = VideoToolSchemas.inspect_work.output.shape.clips.unwrap().element.parse(
      VideoToolSchemas.inspect_work.output.parse(
        await videoTool({
          editor,
          queue,
          frames: inspector,
          name: 'inspect_work',
          input: { clipId: 'scene-1' },
          request: signal,
        }),
      ).clips?.[0],
    );
    expect(compactMain.clip.takes).toHaveLength(1);
    expect(compactMain.clip.takes[0]?.id).toBe('t-v2');
    expect(compactMain.otherTakes).toEqual([
      { id: 't-v1', label: '初稿', kind: 'primitive_scene' },
    ]);

    const fullMain = VideoToolSchemas.inspect_work.output.shape.clips.unwrap().element.parse(
      VideoToolSchemas.inspect_work.output.parse(
        await videoTool({
          editor,
          queue,
          frames: inspector,
          name: 'inspect_work',
          input: { clipId: 'scene-1', includeAllTakes: true },
          request: signal,
        }),
      ).clips?.[0],
    );
    expect(fullMain.clip.takes).toHaveLength(2);
    expect(fullMain.otherTakes).toBeUndefined();

    const compactVoice = VideoToolSchemas.inspect_work.output.shape.clips.unwrap().element.parse(
      VideoToolSchemas.inspect_work.output.parse(
        await videoTool({
          editor,
          queue,
          frames: inspector,
          name: 'inspect_work',
          input: { clipId: 'voice-1' },
          request: signal,
        }),
      ).clips?.[0],
    );
    expect(compactVoice.wordCount).toBe(3);
    const vPayload = compactVoice.clip.takes[0]?.payload;
    expect(vPayload?.kind === 'narration' ? vPayload.words : undefined).toEqual([]);

    const fullVoice = VideoToolSchemas.inspect_work.output.shape.clips.unwrap().element.parse(
      VideoToolSchemas.inspect_work.output.parse(
        await videoTool({
          editor,
          queue,
          frames: inspector,
          name: 'inspect_work',
          input: { clipId: 'voice-1', includeWords: true },
          request: signal,
        }),
      ).clips?.[0],
    );
    const vFullPayload = fullVoice.clip.takes[0]?.payload;
    expect(vFullPayload?.kind === 'narration' ? vFullPayload.words.length : 0).toBe(3);

    const batched = (await videoTool({
      editor,
      queue,
      frames: inspector,
      name: 'inspect_work',
      input: { clipIds: ['scene-1', 'voice-1'], includeWords: true },
      request: signal,
    })) as { clips: Array<NonNullable<VideoToolOutput<'inspect_work'>['clips']>[number]> };
    expect(batched.clips.map((item) => item.clip.id)).toEqual(['scene-1', 'voice-1']);
    const batchedVoice = batched.clips[1]?.clip.takes[0]?.payload;
    expect(batchedVoice?.kind === 'narration' ? batchedVoice.words.length : 0).toBe(3);
  });

  it('preview_canvas 超额抽帧保留首尾，提示列出实际帧时间', async () => {
    const { editor, queue } = createTestWork();
    const inspect = vi.fn<FrameInspectorPort['inspect']>(async (_, { frameIndices }) => ({
      frames: frameIndices.map((frameIndex) => ({ frameIndex, issues: [] })),
      contactSheet: { mimeType: 'image/jpeg', data: 'YQ==' },
    }));
    const preview = async (input: object) =>
      VideoToolSchemas.preview_canvas.output.options[0].parse(
        await videoTool({
          editor,
          queue,
          frames: { inspect },
          name: 'preview_canvas',
          input,
          request: new AbortController().signal,
        }),
      );
    const atSec = Array.from({ length: 20 }, (_, i) => (19 - i) / 5);
    for (const [input, last, count] of [
      [{ atSec: [...atSec, 0] }, 114, 21],
      [{ rangeSec: [0, 4], sampleCount: 20 }, 119, 20],
    ] as const) {
      const result = await preview(input);
      const times = result.frames.map((frame) => frame.timeSec);
      expect(times).toHaveLength(16);
      expect(times[0]).toBe(0);
      expect(times.at(-1)).toBe(last / 30);
      expect(inspect.mock.lastCall?.[1].frameIndices).toHaveLength(16);
      expect(result.sampleNotice).toBe(
        `本次请求 ${count} 帧，超过单次上限 16 帧，已均匀取其中 16 帧：${times.join('、')}。需要更多请分次查看。`,
      );
      if ('atSec' in input)
        expect(times).toEqual(Array.from({ length: 16 }, (_, i) => Math.round((i * 19) / 15) / 5));
    }
    expect(await preview({ sampleCount: 16 })).not.toHaveProperty('sampleNotice');
    // 去重后不超额时照常返回，不能谎称截取了 16 帧。
    const repeated = await preview({ atSec: [...atSec.slice(0, 10), ...atSec.slice(0, 10)] });
    expect(repeated.frames).toHaveLength(10);
    expect(repeated).not.toHaveProperty('sampleNotice');
  });

  it('preview_canvas 分镜 支持全片、单片段与时间段动态采样，落盘到只读沙箱目录并支持 saveOnly 与 LRU 清理', async () => {
    const { dir, editor, queue } = createTestWork();
    const inspectMock = vi.fn<FrameInspectorPort['inspect']>(async (_work, input) => ({
      frames: input.frameIndices.map((frameIndex) => ({ frameIndex, issues: [] })),
      contactSheet: { mimeType: 'image/jpeg', data: Buffer.from('fake-jpg').toString('base64') },
    }));
    const signal = new AbortController().signal;

    // 1. 全片分镜总检
    const board = (await videoTool({
      editor,
      queue,
      frames: { inspect: inspectMock },
      name: 'preview_canvas',
      input: {},
      request: signal,
    })) as ReturnType<(typeof VideoToolSchemas.preview_canvas.output.options)[0]['parse']>;
    expect(board.mode).toBe('storyboard');
    expect(board.frames).toHaveLength(9);
    expect(board.review).toBeDefined();
    expect(board.contactSheet?.mimeType).toBe('image/jpeg');
    expect(board.previewPath?.startsWith(`${AGENT_PREVIEW_DIR}/`)).toBe(true);
    const fullPreviewPath = join(dir, board.previewPath ?? '');
    expect(existsSync(fullPreviewPath)).toBe(true);

    // 验证 AcpPolicy 对 .linetest/agent-preview/ 仅允许只读、拒绝写入。
    const policy = new AcpPolicy(dir, join(dir, 'config.json'));
    expect(policy.file('read', fullPreviewPath)).toBe(realpathSync.native(fullPreviewPath));
    expect(() => policy.file('write', fullPreviewPath)).toThrow();

    // 2. 单片段连续采样 + saveOnly 不返回内联图像
    const clipMotion = (await videoTool({
      editor,
      queue,
      frames: { inspect: inspectMock },
      name: 'preview_canvas',
      input: { clipId: 'scene-2', sampleCount: 6, saveOnly: true, region: [0, 0, 0.5, 1] },
      request: signal,
    })) as ReturnType<(typeof VideoToolSchemas.preview_canvas.output.options)[0]['parse']>;
    expect(inspectMock.mock.lastCall?.[1].region).toEqual([0, 0, 0.5, 1]);
    expect(clipMotion.mode).toBe('clip');
    expect(clipMotion.frames.length).toBe(6);
    expect(clipMotion.frames.every((f) => f.clipId === 'scene-2')).toBe(true);
    expect(clipMotion.contactSheet).toBeUndefined();
    expect(clipMotion.previewPath).toBeTruthy();

    // 3. 连续时间段采样
    const rangeMotion = (await videoTool({
      editor,
      queue,
      frames: { inspect: inspectMock },
      name: 'preview_canvas',
      input: { rangeSec: [1, 4], sampleCount: 5 },
      request: signal,
    })) as ReturnType<(typeof VideoToolSchemas.preview_canvas.output.options)[0]['parse']>;
    expect(rangeMotion.mode).toBe('range');
    expect(rangeMotion.frames[0]?.timeSec).toBe(1);
    expect(rangeMotion.frames.at(-1)?.timeSec).toBeLessThanOrEqual(4);

    // 4. LRU 自动清理：写入超过上限的文件后磁盘仍控制在 MAX_AGENT_PREVIEW_FILES 内
    for (let i = 0; i < MAX_AGENT_PREVIEW_FILES + 4; i++) {
      writeAgentPreviewImage(dir, 'lru', {
        mimeType: 'image/jpeg',
        data: Buffer.from(`img-${i}`).toString('base64'),
      });
    }
    const kept = readdirSync(join(dir, AGENT_PREVIEW_DIR));
    expect(kept.length).toBeLessThanOrEqual(MAX_AGENT_PREVIEW_FILES);
  });

  it('preview_canvas 视频 快速输出局部轻量 MP4 至 .linetest/agent-preview/ 并裁剪混音区间', async () => {
    const { dir, editor, queue } = createTestWork();
    const signal = new AbortController().signal;
    const exportWork = vi.fn<NonNullable<VideoToolServices['exportWork']>>(
      async (_work, _dir, _preset, options) => {
        const targetPath = options.outputPath;
        if (!targetPath) throw new Error('缺少目标路径');
        options.progress?.(1);
        writeFileSync(targetPath, Buffer.from('00000020ftypisom-mock-mp4'));
        return targetPath;
      },
    );

    const out = (await videoTool({
      editor,
      queue,
      frames: { inspect: vi.fn() },
      name: 'preview_canvas',
      input: { video: true, clipId: 'scene-2', maxEdge: 641, fps: 15, includeAudio: true },
      request: signal,
      services: { exportWork },
    })) as ReturnType<(typeof VideoToolSchemas.preview_canvas.output.options)[1]['parse']>;

    expect(out.previewPath.startsWith(`${AGENT_PREVIEW_DIR}/`)).toBe(true);
    expect(out.previewPath.endsWith('.mp4')).toBe(true);
    expect(out.mimeType).toBe('video/mp4');
    expect(out.widthPx % 2).toBe(0);
    expect(out.heightPx % 2).toBe(0);
    expect(out.fps).toBe(15);
    expect(out.startSec).toBe(3);
    expect(out.endSec).toBe(7);
    expect(out.durationSec).toBe(4);
    expect(out.hasAudio).toBe(true);
    expect(out.sizeBytes).toBeGreaterThan(0);
    expect(existsSync(join(dir, out.previewPath))).toBe(true);
    expect(exportWork).toHaveBeenCalledOnce();
    const callOptions = exportWork.mock.calls[0]?.[3];
    expect(callOptions?.clipWindow).toEqual({
      startFrame: 45,
      endFrame: 105,
      includeAudio: true,
    });

    // 验证音频区间裁剪：窗口 [2s, 5s] 裁切 0-10s 循环底乐与 0-3s 人声，且过滤 6-8s 区间外音频
    const sliced = sliceAudioInputsForWindow(
      [
        {
          path: '/a.wav',
          clip: {
            startSeconds: 0,
            durationSeconds: 10,
            sourceStartSeconds: 0,
            sourceDurationSeconds: 16,
            loop: true,
            loopOffsetSeconds: 1,
            voice: false,
            duckWindows: [{ startSeconds: 1, endSeconds: 3 }],
            gains: [{ startSeconds: 0, endSeconds: 10, gainDb: -6 }],
          },
        },
        {
          path: '/b.wav',
          clip: {
            startSeconds: 6,
            durationSeconds: 2,
            sourceStartSeconds: 0,
            sourceDurationSeconds: 2,
            voice: true,
            gains: [],
          },
        },
      ],
      2,
      5,
    );
    expect(sliced).toHaveLength(1);
    expect(sliced[0]?.clip).toMatchObject({
      startSeconds: 0,
      durationSeconds: 3,
      loopOffsetSeconds: 3,
      duckWindows: [{ startSeconds: -1, endSeconds: 1 }],
      gains: [{ startSeconds: 0, endSeconds: 3, gainDb: -6 }],
    });
  });
});

it('体检只建一个低分辨率窗口，逐帧检查作品区间，文本通道保留事件，只有跳变给建议', async () => {
  const { dir, editor, queue } = createTestWork();
  const dispose = vi.fn();
  const capture = vi.fn();
  let i = 0;
  const captureRaw = vi.fn(async () => {
    const frame = i++;
    return {
      bytes: Buffer.alloc(108 * 192 * 4, frame >= 6 && frame < 12 ? 255 : 0),
      reused: false,
    };
  });
  const factory = vi.fn(() => ({ capture, captureRaw, dispose }));
  const input = { motionCheck: true, rangeSec: [2.8, 3.4], aspectRatio: '9:16' };
  const result = await videoTool({
    editor,
    queue,
    name: 'preview_canvas',
    input,
    frames: new OffscreenFrameInspector(factory),
    request: new AbortController().signal,
  });
  expect(factory).toHaveBeenCalledExactlyOnceWith(
    { widthPx: 108, heightPx: 192, aspectRatio: '9:16' },
    expect.any(AbortSignal),
  );
  expect(captureRaw).toHaveBeenCalledTimes(18);
  expect(result).not.toHaveProperty('motion.layoutIssues');
  expect(capture).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
  expect(existsSync(join(dir, AGENT_PREVIEW_DIR))).toBe(false);
  const cuts = [{ atSec: 3, fromClipId: 'scene-1', toClipId: 'scene-2', changedPct: 100 }];
  expect(result).toEqual({
    motion: {
      rangeSec: [2.8, 3.4],
      fps: 30,
      checkedFrames: 18,
      elapsedMs: expect.any(Number),
      jumps: [{ atSec: 3.2, clipId: 'scene-2', localSec: 0.2, changedPct: 100 }],
      cuts,
      pacing: { lulls: [], medianChangedPct: 100, quietFractionPct: 0, weakestWindows: [] },
    },
  });
  expect(stripToolOutputImages('preview_canvas', result)).toEqual(result);
  expect(extractQualitySignals('preview_canvas', input, result)).toMatchObject({
    hard: [],
    advice: ['motion_jump'],
  });
  expect(
    extractQualitySignals('preview_canvas', input, { motion: { jumps: [], cuts } }).advice,
  ).toEqual([]);
});

it.each([
  ['scene-1', 0, 91, [3]],
  ['scene-2', 89, 211, [3, 7]],
  ['scene-3', 209, 240, [7]],
] as const)('按片段体检 %s 覆盖作品内相邻切点', async (clipId, start, end, times) => {
  const { editor, queue } = createTestWork(undefined, true);
  let frame = start;
  const frames = new OffscreenFrameInspector(() => ({
    capture: vi.fn(),
    captureRaw: async () => {
      const index = frame++;
      return Buffer.alloc(192 * 108 * 4, index >= 90 && index < 210 ? 255 : 0);
    },
    dispose() {},
  }));
  const result = await videoTool({
    editor,
    queue,
    frames,
    request: new AbortController().signal,
    name: 'preview_canvas',
    input: { motionCheck: true, clipId },
  });
  expect(frame).toBe(end);
  expect(result).toMatchObject({
    motion: {
      rangeSec: [start / 30, end / 30],
      checkedFrames: end - start,
      jumps: [],
      cuts: times.map((atSec) => ({ atSec, changedPct: 100 })),
    },
  });
});

it('长片段按待审投影截断到 30 秒，将暂存画面源码传给体检，正式作品不变', async () => {
  const { editor, queue } = createTestWork();
  const inspectMotion = vi.fn<NonNullable<FrameInspectorPort['inspectMotion']>>(async () => ({
    jumps: [],
    cuts: [],
  }));
  const call = {
    editor,
    queue,
    frames: { inspect: vi.fn(), inspectMotion },
    request: new AbortController().signal,
  };
  const code = 'export function renderFrame() { return \'<rect width="10" height="10"/>\'; }';
  const scene = VideoToolSchemas.write_scene.output.parse(
    await videoTool({
      ...call,
      name: 'write_scene',
      input: { runtime: 'svg', code, durationSec: 40 },
    }),
  );
  const args = { motionCheck: true, cardId: scene.card.cardId };
  for (const target of [{ clipId: scene.clipId }, { rangeSec: [7, 47] }]) {
    const result = await videoTool({
      ...call,
      name: 'preview_canvas',
      input: { ...args, ...target },
    });
    expect(result).toEqual({
      motion: {
        rangeSec: ['clipId' in target ? 209 / 30 : 7, 37],
        fps: 30,
        checkedFrames: 'clipId' in target ? 901 : 900,
        truncated: true,
        jumps: [],
        cuts: [],
        elapsedMs: expect.any(Number),
      },
    });
  }
  const window = inspectMotion.mock.calls[0]?.[1];
  expect(window).toMatchObject({ startFrame: 209, endFrame: 1110, clipId: scene.clipId });
  expect(window?.stagedSources?.get(scene.stagingPath)).toBe(code);
  expect(call.frames.inspect).not.toHaveBeenCalled();
  await expect(
    videoTool({
      ...call,
      name: 'preview_canvas',
      input: { motionCheck: true, clipId: scene.clipId },
    }),
  ).rejects.toThrow('找不到');
  expect(inspectMotion).toHaveBeenCalledTimes(2);
});

it.each(['取消', '失败'])('体检抓帧%s时中断队列并且只释放一次窗口', async (mode) => {
  const { editor, queue } = createTestWork();
  const controller = new AbortController();
  const dispose = vi.fn();
  const captureRaw = vi.fn(async () => {
    if (mode === '失败') throw new Error('抓帧失败');
    controller.abort();
    // 模拟离屏页销毁后再也不会发回 IPC 结果。
    return new Promise<Buffer>(() => {});
  });
  const frames = new OffscreenFrameInspector(() => ({ capture: vi.fn(), captureRaw, dispose }));
  await expect(
    videoTool({
      editor,
      queue,
      frames,
      request: controller.signal,
      name: 'preview_canvas',
      input: { motionCheck: true, clipId: 'scene-1' },
    }),
  ).rejects.toThrow(mode);
  expect(captureRaw).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});

it('按作品分数帧率检查半开区间，片段内秒数从片段的首帧计算', async () => {
  const { editor, queue } = createTestWork({ numerator: 24000, denominator: 1001 });
  let frame = 72;
  const frames = new OffscreenFrameInspector(() => ({
    capture: vi.fn(),
    captureRaw: async () => Buffer.alloc(192 * 108 * 4, frame++ < 78 ? 0 : 255),
    dispose() {},
  }));
  const result = await videoTool({
    editor,
    queue,
    frames,
    request: new AbortController().signal,
    name: 'preview_canvas',
    input: { motionCheck: true, rangeSec: [3.003, 3.5035] },
  });
  expect(result).toMatchObject({
    motion: {
      rangeSec: [3.003, 3.5035],
      fps: 24000 / 1001,
      checkedFrames: 12,
      jumps: [{ atSec: (78 * 1001) / 24000, clipId: 'scene-2', localSec: (6 * 1001) / 24000 }],
    },
  });
});
