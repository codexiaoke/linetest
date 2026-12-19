import { nodeExecutable } from '../../__tests__/fixtures/node-executable.js';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { VideoToolSchemas } from '@linetest/contracts';
import {
  acceptEdit,
  callDirector,
  currentWork,
  withMediaWork,
} from '../../__tests__/fixtures/media-fixtures.js';
import { unavailableFrames } from '../../infra/ports.js';
import { GlobalResourceScheduler } from '../../infra/resource-scheduler.js';
import { cards } from './audio-wiring-helpers.js';
import type { HostOptions } from '../types.js';

const jpeg =
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYzLjI0LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABwEBAQAAAAAAAAAAAAAAAAAABQcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCOAL+Kf//Z';

// 夹具已是 16×16 JPEG，解码进程只回传原图与尺寸，保留真实入库、指纹核验和后台分析。
function imageDecoder(root: string) {
  const path = nodeExecutable(root, 'ffmpeg');
  writeFileSync(
    path,
    `#!${process.execPath}
if (process.argv.includes('-version')) {
  console.log('ffmpeg version fixture\\nconfiguration: --disable-gpl');
} else {
  console.error('[Parsed_showinfo_0 @ fixture] s:16x16');
  process.stdout.write(require('node:fs').readFileSync(process.argv[process.argv.indexOf('-i') + 1]));
}
`,
    { mode: 0o700 },
  );
  return path;
}

it.each([true, false])('注入视觉描述器为 %s 时，图片分析只按配置生成场记', async (enabled) => {
  const visualNote = { summary: '蓝色方块', subjects: ['方块'] };
  const describeVisual = vi
    .fn<NonNullable<HostOptions['describeVisual']>>()
    .mockResolvedValue({ visualNote });
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('不应联网'));
  try {
    await withMediaWork(
      async (host, _, root) => {
        await host.dispatch({ type: 'set_ffmpeg_path', path: imageDecoder(root) });
        const filePath = join(root, 'blue.jpg');
        writeFileSync(filePath, Buffer.from(jpeg, 'base64'));
        await host.dispatch({ type: 'import_asset', filePath });
        const [asset] = currentWork(host).assets;
        assert(asset);
        const work = host['current'];
        assert(work);
        await work.analysis.settled();
        const details = VideoToolSchemas.inspect_media.output.parse(
          await callDirector(host, 'inspect_media', { assetId: asset.id }),
        );
        assert('analysis' in details);
        expect(details.analysis.status).toBe('done');
        expect(details.visualNote).toEqual(enabled ? visualNote : undefined);
        expect(describeVisual).toHaveBeenCalledTimes(enabled ? 1 : 0);
        if (enabled) {
          const request = describeVisual.mock.calls[0]?.[0];
          expect(request?.asset.id).toBe(asset.id);
          expect(request?.imageJpeg).toEqual(Buffer.from(jpeg, 'base64'));
        }
        expect(network).not.toHaveBeenCalled();
      },
      {
        ...(enabled && { describeVisual }),
        pluginFetch: network,
        frames: {
          ...unavailableFrames,
          async inspectImage(bytes) {
            return { width: 16, height: 16, data: Buffer.from(bytes).toString('base64') };
          },
        },
      },
    );
  } finally {
    network.mockRestore();
  }
});

it('预览与素材查询分别排队等待离屏和分析名额，互不阻塞', async () => {
  const scheduler = new GlobalResourceScheduler({ offscreen: 1, analysis: 1 });
  await withMediaWork(
    async (host) => {
      const offscreen = await scheduler.acquire('offscreen', 'foreground');
      const analysis = await scheduler.acquire('analysis', 'foreground');
      const preview = callDirector(host, 'preview_canvas', { atSec: [0] });
      const media = callDirector(host, 'inspect_media', { query: '方块' });
      try {
        expect(scheduler.snapshot()).toMatchObject({
          offscreen: { queuedForeground: 1 },
          analysis: { queuedForeground: 1 },
        });
        offscreen.release();
        await expect(preview).resolves.toMatchObject({
          mode: 'frames',
          frames: [{ frameIndex: 0, timeSec: 0 }],
        });
        expect(scheduler.snapshot().analysis.queuedForeground).toBe(1);
        analysis.release();
        await expect(media).resolves.toMatchObject({ matches: [] });
        expect(scheduler.snapshot()).toMatchObject({
          offscreen: { active: 0 },
          analysis: { active: 0 },
        });
      } finally {
        offscreen.release();
        analysis.release();
        await Promise.allSettled([preview, media]);
      }
    },
    {
      scheduler,
      frames: {
        async inspect(_, { frameIndices }) {
          return {
            frames: frameIndices.map((frameIndex) => ({
              frameIndex,
              issues: [],
              image: { mimeType: 'image/jpeg', data: jpeg },
            })),
          };
        },
      },
    },
  );
});

it('纯文稿接受后可查片段和导出字幕，录音请求进入当前会话', async () => {
  await withMediaWork(async (host, directory) => {
    const text = '第一句旁白';
    const { clipIds } = VideoToolSchemas.speak_narration.output.parse(
      await acceptEdit(host, 'speak_narration', {
        items: [{ text, atSec: 0.5, durationSec: 2 }],
        synthesize: false,
      }),
    );
    const [clipId] = clipIds;
    assert(clipId);
    await expect(callDirector(host, 'inspect_work', { clipId })).resolves.toMatchObject({
      clips: [{ clip: { id: clipId, startSeconds: 0.5, endSeconds: 2.5 } }],
    });
    const result = await callDirector(host, 'export_work', { kind: 'subtitles', format: 'srt' });
    assert('outputPath' in result);
    expect(readFileSync(join(directory, result.outputPath), 'utf8')).toContain(
      '00:00:00,500 --> 00:00:02,500\n' + text,
    );
    const request = await callDirector(host, 'ask_user', {
      kind: 'record_voice',
      script: text,
      reason: '录制开场旁白',
    });
    assert('requestId' in request);
    expect(host.getSnapshot().session.messages.flatMap((m) => m.items)).toContainEqual(
      expect.objectContaining({
        kind: 'user_request',
        requestId: request.requestId,
        status: 'pending',
        request: { type: 'record_voice', script: text },
      }),
    );
  });
});

it.each([undefined, 'fixed-element'])(
  '替换画面在目标定稿 %j 时拒绝制卡，原片段保持不变',
  async (elementId) => {
    await withMediaWork(async (host) => {
      const scene = {
        track: 'overlay',
        title: '缓存原理图',
        atSec: 0,
        durationSec: 3,
        code: 'export function renderFrame() { return { html: "<div>原图</div>" } }',
      };
      await acceptEdit(host, 'write_scene', scene);
      const clip = currentWork(host).tracks.find((t) => t.kind === 'overlay')?.clips[0];
      if (!clip) throw new Error('缺少原画面');
      await host.dispatch({
        type: 'command',
        command: { type: 'lock_clip', clipId: clip.id, ...(elementId && { elementId }) },
      });
      const before = currentWork(host);
      await expect(
        callDirector(host, 'write_scene', {
          clipId: clip.id,
          code: 'export function renderFrame() { return { html: "<div>新图</div>" } }',
        }),
      ).rejects.toThrow('已定稿锁定');
      expect(currentWork(host)).toEqual(before);
      expect(cards(host)).toHaveLength(1);
    });
  },
);
