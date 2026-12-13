import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ClipSchema, WorkDocumentSchema } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import { mergePortraitWarnings, samplePortraitLayoutWarnings } from '../portrait-layout-audit.js';
import { buildSceneTemplate } from '../scene-templates.js';
import { WorkbenchHostController } from '../workbench-controller.js';

const roots: string[] = [];
function temporary() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-portrait-audit-')));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeClip(id: string, payload: unknown, startTick = 0, endTick = 120_000, extra = {}) {
  return ClipSchema.parse({
    id,
    title: id,
    range: { startTick, endTick },
    takes: [{ id: 'a', label: 'A', payload }],
    activeTakeId: 'a',
    ...extra,
  });
}

describe('竖屏帧级排版采样与 portraitWarnings 对齐', () => {
  it('竖屏排版采样报告跨轨重叠的元素', async () => {
    const root = temporary();
    const workDir = join(root, 'work');
    const host = new WorkbenchHostController({
      config: new AppConfigStore(join(root, 'config')),
    });
    try {
      await host.dispatch({
        type: 'create_work',
        directory: workDir,
        title: '竖屏帧级重叠测试',
        aspectRatio: '9:16',
      });
      const mainTrack = host.getSnapshot().view;
      if (mainTrack.status !== 'base') throw new Error('作品未打开');
      const mainId = mainTrack.work.tracks.find((t) => t.kind === 'main')?.id;
      const overlayId = mainTrack.work.tracks.find((t) => t.kind === 'overlay')?.id;
      if (!mainId || !overlayId) throw new Error('缺少主画面或叠加轨道');

      // 主画与叠加轨同时放两张居中的原语卡片：core 静态 planPortraitReflow 看不到跨轨前景遮挡，
      // 主进程帧级排版采样应检出 overlap 并点名两张卡片。
      await host.dispatch({
        type: 'commands',
        commands: [
          {
            type: 'add_clip',
            trackId: mainId,
            clip: makeClip('main-card', {
              kind: 'primitive_scene',
              objects: [{ id: 'card_a', kind: 'callout_card', title: '主画卡片', body: '内容 A' }],
              actions: [],
            }),
          },
          {
            type: 'add_clip',
            trackId: overlayId,
            clip: makeClip(
              'overlay-card',
              {
                kind: 'primitive_scene',
                objects: [
                  { id: 'card_b', kind: 'callout_card', title: '叠加卡片', body: '内容 B' },
                ],
                actions: [],
              },
              0,
              120_000,
              {
                transform: {
                  x: 0.08,
                  y: 0.1,
                  width: 0.78,
                  height: 0.65,
                  rotationDegrees: 0,
                  opacity: 1,
                  blendMode: 'normal',
                  fit: 'contain',
                },
              },
            ),
          },
        ],
      });

      const view = host.getSnapshot().view;
      if (view.status !== 'base') throw Error('缺少作品');
      const warnings = await samplePortraitLayoutWarnings(
        WorkDocumentSchema.parse(view.work),
        workDir,
      );
      expect(warnings).toContainEqual(
        expect.objectContaining({
          reason: 'overlap',
          message: expect.stringContaining('card_a、card_b'),
        }),
      );
    } finally {
      await host.close();
    }
  });

  it('叠加轨全幅不透明原理模板遮蔽主画轨原语时，竖屏采样不误报前景遮挡', async () => {
    const root = temporary();
    const workDir = join(root, 'work');
    const host = new WorkbenchHostController({
      config: new AppConfigStore(join(root, 'config')),
    });
    try {
      await host.dispatch({
        type: 'create_work',
        directory: workDir,
        title: '原理模板遮蔽零误报',
        aspectRatio: '9:16',
      });
      const built = buildSceneTemplate('principle_param_sweep');
      mkdirSync(join(workDir, 'scenes'), { recursive: true });
      writeFileSync(join(workDir, 'scenes/sweep.ts'), built.code);

      const view = host.getSnapshot().view;
      if (view.status !== 'base') throw new Error('作品未打开');
      const mainId = view.work.tracks.find((t) => t.kind === 'main')?.id;
      const overlayId = view.work.tracks.find((t) => t.kind === 'overlay')?.id;
      const voiceId = view.work.tracks.find((t) => t.kind === 'voice')?.id;
      if (!mainId || !overlayId || !voiceId) throw new Error('缺少标准轨道');

      await host.dispatch({
        type: 'commands',
        commands: [
          {
            type: 'add_clip',
            trackId: mainId,
            clip: makeClip('main-old', {
              kind: 'primitive_scene',
              objects: [{ id: 'subject', kind: 'callout_card', title: '旧卡片', body: '被遮蔽' }],
              actions: [],
            }),
          },
          {
            type: 'add_clip',
            trackId: overlayId,
            clip: makeClip('ov-principle', {
              kind: 'custom_scene',
              path: 'scenes/sweep.ts',
              runtime: 'canvas2d',
              props: built.defaultProps,
            }),
          },
          {
            type: 'add_clip',
            trackId: voiceId,
            clip: makeClip('voice-sub', {
              kind: 'narration',
              text: '小模型每格一毫秒，',
              words: [],
            }),
          },
        ],
      });

      const currentView = host.getSnapshot().view;
      if (currentView.status !== 'base') throw new Error('作品未打开');
      const frameWarnings = await samplePortraitLayoutWarnings(
        WorkDocumentSchema.parse(currentView.work),
        workDir,
      );
      expect(frameWarnings.filter((w) => w.reason === 'overlap')).toEqual([]);
    } finally {
      await host.close();
    }
  });

  it('mergePortraitWarnings 保留静态告警并去重追加帧级告警', () => {
    const merged = mergePortraitWarnings(
      [{ clipId: 'c1', reason: 'overflow', message: '静态越界' }],
      [
        { clipId: 'c1', reason: 'overflow', message: '重复静态' },
        { clipId: 'c1', elementId: 'card', reason: 'overlap', message: '[F0] card、sub：遮挡' },
        { clipId: 'c1', elementId: 'card', reason: 'overlap', message: '[F30] 重复帧级' },
      ],
    );
    expect(merged).toEqual([
      { clipId: 'c1', reason: 'overflow', message: '静态越界' },
      { clipId: 'c1', elementId: 'card', reason: 'overlap', message: '[F0] card、sub：遮挡' },
    ]);
  });
});
