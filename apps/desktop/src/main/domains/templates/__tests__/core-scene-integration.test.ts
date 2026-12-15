import { acceptCardRequest, applyFixture } from '../../../__tests__/fixtures/media-fixtures.js';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ClipSchema } from '@linetest/contracts';
import {
  evalFrame,
  inspectFrameLayout,
  prepareWorkScenes,
  renderFrameToHtml,
} from '@linetest/scene-runtime';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';

const syntheticPng = {
  mimeType: 'image/png' as const,
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSyoAAAAASUVORK5CYII=',
};

it('默认装配真实内核与画面引擎：语义锚点重排、主轨自动补位、暂存转正与确定性排版自检一致', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lt-core-scene-')));
  const directory = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const host = new WorkbenchHostController({
    config,
    frames: {
      async inspect(work, input, signal) {
        signal.throwIfAborted();
        const timeline = host.getSnapshot().view;
        if (timeline.status === 'empty') throw new Error('未打开作品');
        const prepared = await prepareWorkScenes(work, timeline.timeline);
        const aspect = input.aspectRatio ?? work.aspectRatio;
        const viewport =
          aspect === '9:16'
            ? { widthPx: 1080, heightPx: 1920, aspectRatio: '9:16' as const }
            : { widthPx: 1920, heightPx: 1080, aspectRatio: '16:9' as const };
        return {
          frames: input.frameIndices.map((frameIndex) => {
            signal.throwIfAborted();
            const evaluated = evalFrame(prepared, frameIndex, viewport);
            renderFrameToHtml(evaluated);
            return {
              frameIndex,
              image: syntheticPng,
              issues: inspectFrameLayout(evaluated),
            };
          }),
        };
      },
    },
  });
  try {
    await host.dispatch({ type: 'create_work', directory, title: '内核画面联调' });

    const intro = ClipSchema.parse({
      id: 'intro',
      title: '片头',
      range: { startTick: 0, endTick: 60_000 },
      takes: [
        {
          id: 't-intro',
          label: '原语',
          payload: {
            kind: 'primitive_scene',
            objects: [
              {
                kind: 'callout_card',
                id: 'card-a',
                title: '确定性时间轴',
                body: '60,000 ticks/s',
              },
            ],
            actions: [],
          },
        },
      ],
      activeTakeId: 't-intro',
    });

    const lesson = ClipSchema.parse({
      id: 'lesson',
      title: '讲解主镜头',
      range: { startTick: 60_000, endTick: 180_000 },
      cues: [{ id: 'enter', label: '进入讲解', atTick: 0 }],
      takes: [
        {
          id: 't-lesson',
          label: '代码步进',
          payload: {
            kind: 'primitive_scene',
            objects: [
              {
                kind: 'code_stepper',
                id: 'code-main',
                language: 'typescript',
                steps: ['const fps = 30;', 'const ticksPerSecond = 60_000;\nconst fps = 30;'],
              },
            ],
            actions: [
              {
                id: 'step-1',
                targetId: 'code-main',
                kind: 'step',
                params: { stepIndex: 1 },
                timing: { atTick: 30_000 },
                durationTicks: 15_000,
              },
            ],
          },
        },
      ],
      activeTakeId: 't-lesson',
    });

    const voice = ClipSchema.parse({
      id: 'voice-1',
      title: '讲解旁白',
      range: { startTick: 60_000, endTick: 180_000 },
      anchor: { targetClipId: 'lesson', cueId: 'enter', offsetTicks: 0 },
      takes: [
        {
          id: 't-voice',
          label: 'TTS',
          payload: {
            kind: 'narration',
            text: '先看整数刻度模型',
            words: [
              { id: 'w1', text: '先看', startTick: 0, endTick: 20_000 },
              { id: 'w2', text: '整数刻度', startTick: 20_000, endTick: 60_000 },
            ],
          },
        },
      ],
      activeTakeId: 't-voice',
    });

    const calloutOverlay = ClipSchema.parse({
      id: 'overlay-tip',
      title: '关键词标注',
      range: { startTick: 0, endTick: 40_000 },
      anchor: { targetClipId: 'voice-1', cueId: 'w2', offsetTicks: 0 },
      takes: [
        {
          id: 't-tip',
          label: '公式卡',
          payload: {
            kind: 'primitive_scene',
            objects: [{ kind: 'math_formula', id: 'eq-tick', latex: 'T = 60000 \\cdot t' }],
            actions: [],
          },
        },
      ],
      activeTakeId: 't-tip',
    });

    for (const [trackId, clip] of [
      ['main', intro],
      ['main', lesson],
      ['voice', voice],
      ['overlay', calloutOverlay],
    ] as const) {
      applyFixture(host, { type: 'add_clip', trackId, clip });
    }

    const beforeView = host.getSnapshot().view;
    if (beforeView.status !== 'base') throw new Error('应处于正式作品态');
    const resolvedOverlayBefore = beforeView.timeline.clips.find((c) => c.clipId === 'overlay-tip');
    expect(resolvedOverlayBefore?.range).toEqual({ startTick: 80_000, endTick: 120_000 });
    expect(resolvedOverlayBefore?.startFrame).toBe(40);

    // 删除片头后，主轨自动左移补位，锚定在主镜头与旁白词上的叠加层同步前移 60,000 ticks。
    applyFixture(host, { type: 'remove_clip', clipId: 'intro' });
    const afterView = host.getSnapshot().view;
    if (afterView.status !== 'base') throw new Error('应处于正式作品态');
    expect(afterView.work.tracks.find((t) => t.id === 'main')?.clips[0]?.range).toEqual({
      startTick: 0,
      endTick: 120_000,
    });
    const resolvedOverlayAfter = afterView.timeline.clips.find((c) => c.clipId === 'overlay-tip');
    expect(resolvedOverlayAfter?.range).toEqual({ startTick: 20_000, endTick: 60_000 });
    expect(resolvedOverlayAfter?.startFrame).toBe(10);

    const prepared = await prepareWorkScenes(afterView.work, afterView.timeline);
    const frameA = evalFrame(prepared, 25, { widthPx: 1920, heightPx: 1080, aspectRatio: '16:9' });
    const frameB = evalFrame(prepared, 25, { widthPx: 1920, heightPx: 1080, aspectRatio: '16:9' });
    expect(renderFrameToHtml(frameA)).toBe(renderFrameToHtml(frameB));
    expect(renderFrameToHtml(frameA)).toContain('data-element-id="eq-tick"');

    // 验证暂存自定义画面在真实内核下可先试看投影，接受后原子转正落盘。
    writeFileSync(join(directory, 'scenes/.staging/outro.tsx'), 'export const outro = true;\n');
    const current = Reflect.get(host, 'current') as { editor: { staged: (p: string) => void } };
    current.editor.staged('scenes/.staging/outro.tsx');
    const card = host
      .getSnapshot()
      .session.messages.flatMap((m) => m.items)
      .find((i) => i.kind === 'modification');
    if (!card || card.kind !== 'modification') throw new Error('未生成暂存画面修改卡');

    await host.dispatch({ type: 'review_card', cardId: card.card.cardId, action: 'preview' });
    const previewView = host.getSnapshot().view;
    expect(previewView.status).toBe('preview');
    expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).not.toContain('outro.tsx');

    await host.dispatch(acceptCardRequest(host, card.card.cardId));
    expect(existsSync(join(directory, 'scenes/outro.tsx'))).toBe(true);
    expect(existsSync(join(directory, 'scenes/.staging/outro.tsx'))).toBe(false);
    expect(readFileSync(join(directory, 'linetest.json'), 'utf8')).toContain('scenes/outro.tsx');
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
