import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ClipSchema,
  VideoToolSchemas,
  WORK_VISUAL_THEME_PRESETS,
  WorkDocumentSchema,
  type VideoToolName,
  type VideoToolOutput,
  type WorkDocument,
} from '@linetest/contracts';
import { onTestFinished } from 'vitest';
import { videoTool } from '../../../agent/video-tools/video-tools.js';
import { JobQueue } from '../../../infra/job-queue.js';
import { coreDomain, type FrameInspectorPort } from '../../../infra/ports.js';
import { WorkEditor } from '../editor/work-editor.js';
import { SessionLog } from '../storage/session-log.js';
import { WorkRepository } from '../storage/work-repository.js';

export const VALID_SVG_SCENE = `export function evalFrame(ctx: { width: number; height: number }) {
  return \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \${ctx.width} \${ctx.height}"><rect width="100%" height="100%" fill="#0b101b"/></svg>\`;
}`;

function mainClips() {
  return [
    ClipSchema.parse({
      id: 'intro',
      title: '片头',
      activeTakeId: 'take-1',
      range: { startTick: 0, endTick: 180_000 },
      takes: [
        {
          id: 'take-1',
          label: '初版',
          payload: {
            kind: 'primitive_scene',
            objects: [{ id: 'card', kind: 'callout_card', title: '开场', body: '介绍主题' }],
            actions: [],
          },
        },
      ],
    }),
    ClipSchema.parse({
      id: 'screen-demo',
      title: '录屏演示',
      activeTakeId: 'demo-take',
      range: { startTick: 180_000, endTick: 360_000 },
      takes: [
        {
          id: 'demo-take',
          label: '原片',
          payload: { kind: 'media', assetId: 'demo-video', stream: 'visual' },
        },
      ],
    }),
  ];
}

function sampleLifecycleWork(id: string, title = '修改卡生命周期测试'): WorkDocument {
  return WorkDocumentSchema.parse({
    schemaVersion: 1,
    metadata: { id, title },
    aspectRatio: '16:9',
    fps: { numerator: 30, denominator: 1 },
    visualTheme: WORK_VISUAL_THEME_PRESETS[0].theme,
    transitions: [],
    annotations: [],
    assets: [
      {
        id: 'demo-video',
        kind: 'video',
        sha256: 'a'.repeat(64),
        durationTicks: 180_000,
        licenseStatus: 'owned',
        location: { kind: 'archived', path: 'assets/captures/demo.mp4' },
      },
    ],
    tracks: [
      {
        id: 'main',
        kind: 'main',
        title: '主画',
        clips: mainClips(),
      },
      {
        id: 'overlay',
        kind: 'overlay',
        title: '叠加层',
        clips: [
          ClipSchema.parse({
            id: 'overlay-badge',
            title: '角标说明',
            activeTakeId: 'ov-1',
            range: { startTick: 30_000, endTick: 150_000 },
            takes: [
              {
                id: 'ov-1',
                label: '原叠加',
                payload: {
                  kind: 'primitive_scene',
                  objects: [{ id: 'ov-card', kind: 'callout_card', title: '提示', body: '旧版' }],
                  actions: [],
                },
              },
            ],
          }),
        ],
      },
      {
        id: 'voice',
        kind: 'voice',
        title: '旁白',
        clips: [
          ClipSchema.parse({
            id: 'nar-1',
            title: '开场台词',
            activeTakeId: 'nar-take-1',
            range: { startTick: 0, endTick: 180_000 },
            takes: [
              {
                id: 'nar-take-1',
                label: '原稿',
                payload: {
                  kind: 'narration',
                  text: '这是用来测试静音阅读排时的台词，包含足够字数。',
                  words: [],
                },
              },
            ],
          }),
        ],
      },
    ],
  });
}

export function findWorkClip(work: WorkDocument, trackId: string, clipId: string) {
  return work.tracks.find((t) => t.id === trackId)?.clips.find((c) => c.id === clipId);
}

export function createLifecycleHarness(dirs: string[], workId = 'work-a') {
  const dir = mkdtempSync(join(tmpdir(), 'lt-card-lifecycle-'));
  dirs.push(dir);
  const repo = WorkRepository.create(dir, sampleLifecycleWork(workId));
  const changed = () => {};
  const log = new SessionLog(repo.index, changed);
  const editor = new WorkEditor({ repo, log, domain: coreDomain, changed });
  const queue = new JobQueue();
  onTestFinished(() => queue.close());
  const inspector: FrameInspectorPort & {
    inspect: (
      ...args: [...Parameters<FrameInspectorPort['inspect']>, ReadonlyMap<string, string>?]
    ) => ReturnType<FrameInspectorPort['inspect']>;
  } = {
    async inspect(_work, args) {
      return { frames: args.frameIndices.map((frameIndex) => ({ frameIndex, issues: [] })) };
    },
    async smokeRenderSurface() {
      // 合成测试桩，模拟离屏校验通过。
    },
  };
  const signal = new AbortController().signal;
  const call = async <T extends VideoToolName>(
    name: T,
    input: unknown,
  ): Promise<VideoToolOutput<T>> =>
    VideoToolSchemas[name].output.parse(
      await videoTool({ editor, queue, frames: inspector, name, input, request: signal }),
    ) as VideoToolOutput<T>;
  const edit = async (input: object) => {
    const result = await call('edit_timeline', input);
    if (!('card' in result)) throw Error('缺少修改卡');
    return result;
  };
  return { dir, repo, log, editor, call, edit };
}

export function cleanupDirs(dirs: string[]) {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
