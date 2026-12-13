import { SceneBranches, AutoEditBranches } from '@linetest/contracts';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ClipSchema,
  formatShortCardId,
  ModificationCardSchema,
  VideoToolSchemas,
  WORK_VISUAL_THEME_PRESETS,
  WorkDocumentSchema,
  type VideoToolName,
  type VideoToolOutput,
  type WorkDocument,
} from '@linetest/contracts';
import { JobQueue } from '../job-queue.js';
import { coreDomain, type FrameInspectorPort } from '../ports.js';
import { SessionLog } from '../session-log.js';
import { videoTool } from '../video-tools.js';
import { WorkEditor } from '../work-editor.js';
import { WorkRepository } from '../work-repository.js';

const dirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function sampleWork(id: string, title = '修改卡生命周期测试'): WorkDocument {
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
        clips: [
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
        ],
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

function createHarness(workId = 'work-a') {
  const dir = createTempDir('lt-card-lifecycle-');
  const repo = WorkRepository.create(dir, sampleWork(workId));
  const changed = () => {};
  const log = new SessionLog(repo.index, changed);
  const editor = new WorkEditor(repo, log, coreDomain, changed);
  const queue = new JobQueue();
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
      await videoTool(editor, queue, inspector, name, input, signal),
    ) as VideoToolOutput<T>;
  return { dir, repo, log, editor, call };
}

const VALID_SVG_SCENE = `export function evalFrame(ctx: { width: number; height: number }) {
  return \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \${ctx.width} \${ctx.height}"><rect width="100%" height="100%" fill="#0b101b"/></svg>\`;
}`;

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('修改卡取代、撤回与短 ID 宿主生命周期', () => {
  it('取代待审卡后旧卡不可接受、不计入待审数、自动退出试看、清理暂存文件且作品不变', async () => {
    const { dir, repo, log, editor, call } = createHarness('work-supersede');
    try {
      const first = await call('propose_custom_scene', {
        summary: '初版自定义片头',
        clipId: 'intro',
        takeId: 'svg-v1',
        label: 'SVG v1',
        fileName: 'hero-v1.ts',
        runtime: 'svg',
        code: VALID_SVG_SCENE,
        props: {},
      });

      expect(first.card.status).toBe('pending');
      expect(existsSync(join(dir, first.stagingPath))).toBe(true);

      // 进入旧卡试看态并记录正式作品基准。
      editor.review(first.card.cardId, 'preview');
      expect(editor.view().status).toBe('preview');
      const manifestBefore = readFileSync(join(dir, 'linetest.json'), 'utf8');
      const workBefore = repo.work;

      // 通过 8 位短 ID 取代旧卡。
      const shortFirst = first.card.cardId.slice(0, 8);
      const second = await call('propose_custom_scene', {
        summary: '修正版自定义片头',
        clipId: 'intro',
        takeId: 'svg-v2',
        label: 'SVG v2',
        fileName: 'hero-v2.ts',
        runtime: 'svg',
        code: VALID_SVG_SCENE,
        props: {},
        supersedesCardId: shortFirst,
      });

      expect(second.card.status).toBe('pending');
      expect(second.card.supersedesCardId).toBe(first.card.cardId);

      // 旧卡状态转为 superseded 并记录新卡 ID，自动退出试看并回收旧暂存文件。
      const updatedOld = log.card(first.card.cardId).card;
      expect(updatedOld.status).toBe('superseded');
      expect(updatedOld.supersededByCardId).toBe(second.card.cardId);
      expect(editor.view().status).toBe('base');
      expect(existsSync(join(dir, first.stagingPath))).toBe(false);
      expect(existsSync(join(dir, second.stagingPath))).toBe(true);

      // 旧卡不能再被接受、试看、拒绝或抽取投影。
      expect(() => editor.review(first.card.cardId, 'accept')).toThrow(/已被取代/);
      expect(() => editor.review(first.card.cardId, 'preview')).toThrow(/已被取代/);
      expect(() => editor.review(first.card.cardId, 'reject')).toThrow(/已被取代/);
      expect(() => editor.previewCard(first.card.cardId)).toThrow(/待审/);

      // 待审卡计数仅统计新卡，不计已被取代的旧卡。
      const outline = await call('get_work_outline', {});
      expect(outline.pendingCardCount).toBe(1);

      // 取代绝不让任何改动生效：正式作品与清单逐字节不变。
      expect(repo.work).toBe(workBefore);
      expect(readFileSync(join(dir, 'linetest.json'), 'utf8')).toBe(manifestBefore);
    } finally {
      repo.close();
    }
  });

  it('取代不存在、已接受、已拒绝、已取代、已撤回、其他会话或其他作品的卡均被拒绝', async () => {
    const a = createHarness('work-a');
    const b = createHarness('work-b');
    try {
      const cardA = await a.call('propose_timeline_edit', {
        summary: 'A 作品待审卡',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      });
      const cardB = await b.call('propose_timeline_edit', {
        summary: 'B 作品待审卡',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      });

      const trySupersede = (harness: ReturnType<typeof createHarness>, targetId: string) =>
        harness.call('propose_timeline_edit', {
          summary: '尝试取代',
          commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
          supersedesCardId: targetId,
        });

      // 不存在的卡与属于其他作品的卡。
      await expect(trySupersede(a, 'missing-card-id')).rejects.toThrow(/不存在/);
      await expect(trySupersede(a, cardB.card.cardId)).rejects.toThrow(/不存在/);

      // 属于当前作品的其他会话。
      a.log.createConversation();
      await expect(trySupersede(a, cardA.card.cardId)).rejects.toThrow(/不属于当前会话/);

      // 切回原会话：已拒绝、已接受、已撤回的卡均不可取代。
      const firstConvId = a.log.state.conversations.find(
        (c) => c.id !== a.log.state.activeConversationId,
      )?.id;
      if (!firstConvId) throw new Error('缺少原会话');
      a.log.selectConversation(firstConvId);

      a.editor.review(cardA.card.cardId, 'reject');
      await expect(trySupersede(a, cardA.card.cardId)).rejects.toThrow(/已拒绝/);

      const acceptedCard = await a.call('propose_timeline_edit', {
        summary: '准备接受',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      });
      a.editor.review(acceptedCard.card.cardId, 'accept');
      await expect(trySupersede(a, acceptedCard.card.cardId)).rejects.toThrow(/已接受/);

      const withdrawnTarget = await a.call('propose_timeline_edit', {
        summary: '准备撤回',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '16:9' }],
      });
      await a.call('withdraw_change_card', {
        cardId: withdrawnTarget.card.cardId,
        reason: '策略调整',
      });
      await expect(trySupersede(a, withdrawnTarget.card.cardId)).rejects.toThrow(/已撤回/);

      // 若新提案本身不合法，原待审卡必须保持 pending 不被破坏。
      const healthy = await a.call('propose_timeline_edit', {
        summary: '健康待审卡',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '16:9' }],
      });
      await expect(
        a.call('propose_timeline_edit', {
          summary: '坏提案',
          commands: [{ type: 'move_clip', clipId: 'nonexistent', trackId: 'main', startTick: 0 }],
          supersedesCardId: healthy.card.cardId,
        }),
      ).rejects.toThrow();
      expect(a.log.card(healthy.card.cardId).card.status).toBe('pending');
    } finally {
      a.repo.close();
      b.repo.close();
    }
  });

  it('withdraw_change_card 撤回待审卡、退出试看、回收文件，已接受卡另提撤销卡', async () => {
    const { dir, repo, log, editor, call } = createHarness('work-withdraw');
    try {
      const staged = await call('propose_custom_scene', {
        summary: '待撤回画面',
        clipId: 'intro',
        takeId: 'svg-drop',
        label: 'SVG drop',
        fileName: 'drop.ts',
        runtime: 'svg',
        code: VALID_SVG_SCENE,
        props: {},
      });

      editor.review(staged.card.cardId, 'preview');
      expect(editor.view().status).toBe('preview');
      const manifestBefore = readFileSync(join(dir, 'linetest.json'), 'utf8');
      const workBefore = repo.work;

      // 支持带 `#` 的 8 位短 ID 撤回。
      const receipt = await call('withdraw_change_card', {
        cardId: formatShortCardId(staged.card.cardId),
        reason: '画面与字幕净空冲突，改用新布局',
      });

      expect(receipt).toEqual({
        cardId: staged.card.cardId,
        shortId: formatShortCardId(staged.card.cardId),
        status: 'withdrawn',
        reason: '画面与字幕净空冲突，改用新布局',
      });
      const updated = log.card(staged.card.cardId).card;
      expect(updated.status).toBe('withdrawn');
      expect(updated.withdrawnReason).toBe('画面与字幕净空冲突，改用新布局');
      expect(editor.view().status).toBe('base');
      expect(existsSync(join(dir, staged.stagingPath))).toBe(false);
      expect(repo.work).toBe(workBefore);
      expect(readFileSync(join(dir, 'linetest.json'), 'utf8')).toBe(manifestBefore);

      // 不可重复撤回、不可接受、不可试看。
      await expect(
        call('withdraw_change_card', { cardId: staged.card.cardId, reason: '再次撤回' }),
      ).rejects.toThrow(/已撤回/);
      expect(() => editor.review(staged.card.cardId, 'accept')).toThrow(/已撤回/);

      // 已接受的卡需单独批准撤销；已拒绝的卡不能撤回。
      const toAccept = await call('propose_timeline_edit', {
        summary: '已接受卡',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      });
      editor.review(toAccept.card.cardId, 'accept');
      const undo = await call('withdraw_change_card', {
        cardId: toAccept.card.cardId,
        reason: '想撤回已接受卡',
      });
      expect(undo).toMatchObject({ status: 'pending', undoOfCardId: toAccept.card.cardId });
      expect(repo.work.aspectRatio).toBe('9:16');
      editor.review(undo.cardId, 'reject');
      expect(repo.work.aspectRatio).toBe('9:16');

      const toReject = await call('propose_timeline_edit', {
        summary: '已拒绝卡',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '16:9' }],
      });
      editor.review(toReject.card.cardId, 'reject');
      await expect(
        call('withdraw_change_card', { cardId: toReject.card.cardId, reason: '想撤回已拒绝卡' }),
      ).rejects.toThrow(/已拒绝/);
    } finally {
      repo.close();
    }
  });

  it('8 位短 ID 唯一时解析成功，匹配多张卡时拒绝取代和撤回，传完整 cardId 可精确命中', async () => {
    const { repo, log, call } = createHarness('work-short-id');
    try {
      const cardOne = ModificationCardSchema.parse({
        cardId: '84152d98-aaaa-4000-8000-000000000001',
        status: 'pending',
        summary: '同前缀卡一',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      });
      const cardTwo = ModificationCardSchema.parse({
        cardId: '84152d98-bbbb-4000-8000-000000000002',
        status: 'pending',
        summary: '同前缀卡二',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      });
      log.add('agent', { kind: 'modification', card: cardOne });
      log.add('agent', { kind: 'modification', card: cardTwo });

      // 短 ID 歧义时，取代与撤回均拒绝且两张卡保持原状。
      await expect(
        call('propose_timeline_edit', {
          summary: '歧义取代',
          commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
          supersedesCardId: '84152d98',
        }),
      ).rejects.toThrow(/匹配到多张修改卡/);
      await expect(
        call('withdraw_change_card', { cardId: '#84152d98', reason: '歧义撤回' }),
      ).rejects.toThrow(/匹配到多张修改卡/);
      expect(log.card(cardOne.cardId).card.status).toBe('pending');
      expect(log.card(cardTwo.cardId).card.status).toBe('pending');

      // 传完整 cardId 精确取代卡一、精确撤回卡二。
      const replaced = await call('propose_timeline_edit', {
        summary: '精确取代卡一',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
        supersedesCardId: cardOne.cardId,
      });
      expect(log.card(cardOne.cardId).card.status).toBe('superseded');
      expect(log.card(cardOne.cardId).card.supersededByCardId).toBe(replaced.card.cardId);

      await call('withdraw_change_card', { cardId: cardTwo.cardId, reason: '精确撤回卡二' });
      expect(log.card(cardTwo.cardId).card.status).toBe('withdrawn');
    } finally {
      repo.close();
    }
  });

  it('多种 propose_* 工具均可链式传 supersedesCardId 取代旧待审卡', async () => {
    const { repo, log, call } = createHarness('work-propose-chain');
    try {
      const c1 = SceneBranches.primitive.output.parse(
        await call('propose_scene', {
          kind: 'primitive',
          summary: '原语候选',
          clipId: 'intro',
          takeId: 'prim-2',
          label: '原语 v2',
          scene: {
            kind: 'primitive_scene',
            objects: [{ id: 'box', kind: 'callout_card', title: '标题', body: '正文' }],
            actions: [],
          },
        }),
      );

      const c2 = await call('propose_timeline_edit', {
        summary: '加局部缩放取代原语卡',
        commands: [
          {
            type: 'add_effect',
            clipId: 'intro',
            effect: {
              kind: 'zoom',
              id: 'z-1',
              range: { startTick: 0, endTick: 60_000 },
              region: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
              scale: 1.3,
              enterFraction: 0.2,
              exitFraction: 0.2,
              easing: 'smooth',
            },
          },
        ],
        supersedesCardId: c1.card.cardId,
      });
      expect(log.card(c1.card.cardId).card.status).toBe('superseded');

      const c3 = await call('propose_narration', {
        mode: 'text',
        summary: '新旁白取代特效卡',
        clipId: 'nar-1',
        takeId: 'nar-2',
        label: '旁白 v2',
        narration: { kind: 'narration', text: '更新后的旁白文本', words: [] },
        supersedesCardId: c2.card.cardId.slice(0, 8),
      });
      expect(log.card(c2.card.cardId).card.status).toBe('superseded');

      const c4 = AutoEditBranches.audio_package.output.parse(
        await call('propose_auto_edit', {
          kind: 'audio_package',
          summary: '音频包装取代旁白卡',
          bgm: { presetId: 'minimal_focus', loopToEnd: true, gainDb: -16 },
          supersedesCardId: c3.card.cardId,
        }),
      );
      expect(log.card(c3.card.cardId).card.status).toBe('superseded');

      const c5 = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '舞台模板取代音频卡',
          templateId: 'canvas_blueprint_orbit',
          startTick: 360_000,
          supersedesCardId: c4.card.cardId,
        }),
      );
      expect(log.card(c4.card.cardId).card.status).toBe('superseded');

      const c6 = AutoEditBranches.storyboard_draft.output.parse(
        await call('propose_auto_edit', {
          kind: 'storyboard_draft',
          summary: '分镜粗剪取代舞台卡',
          packId: 'tech_explainer_scifi',
          includeBgm: false,
          scenes: [
            {
              title: '第一幕',
              durationSec: 3,
              visual: {
                kind: 'primitive',
                scene: {
                  kind: 'primitive_scene',
                  objects: [{ id: 's1', kind: 'callout_card', title: '开场', body: '结论' }],
                  actions: [],
                },
              },
            },
          ],
          supersedesCardId: c5.card.cardId,
        }),
      );
      expect(log.card(c5.card.cardId).card.status).toBe('superseded');

      const c7 = AutoEditBranches.portrait_reflow.output.parse(
        await call('propose_auto_edit', {
          kind: 'portrait_reflow',
          summary: '竖屏重排取代粗剪卡',
          supersedesCardId: c6.card.cardId,
        }),
      );
      expect(log.card(c6.card.cardId).card.status).toBe('superseded');

      const c8 = AutoEditBranches.silent_pacing.output.parse(
        await call('propose_auto_edit', {
          kind: 'silent_pacing',
          summary: '静音排时取代竖屏卡',
          cpm: 200,
          supersedesCardId: c7.card.cardId,
        }),
      );
      expect(log.card(c7.card.cardId).card.status).toBe('superseded');
      expect(log.card(c8.card.cardId).card.status).toBe('pending');

      const outline = await call('get_work_outline', {});
      expect(outline.pendingCardCount).toBe(1);
    } finally {
      repo.close();
    }
  });

  it('模板支持原位替换主画/叠加轨片段、插入叠加轨空位、拒绝锁定/非画面片段，拒绝/撤回/取代与撤销重做均正确', async () => {
    const { dir, repo, log, editor, call } = createHarness('work-template-replace');
    try {
      const stagingDir = join(dir, 'scenes/.staging');
      const snapshotsDir = join(dir, '.linetest/staged-snapshots');

      // 1. 插入叠加轨（允许与主画轨时间重合）；音频/人声轨仍拒绝
      const overlayInsert = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '在叠加轨插入公式模板',
          templateId: 'principle_formula_stage',
          trackId: 'overlay',
          startTick: 0,
          durationTicks: 120_000,
          props: {
            title: '叠加公式',
            terms: [{ text: 'E = mc^2', tone: 'accent' }],
            beats: [0.2, 1.0],
          },
        }),
      );
      expect(overlayInsert.card.status).toBe('pending');
      editor.review(overlayInsert.card.cardId, 'accept');
      const overlayClipsAfterInsert = repo.work.tracks.find((t) => t.id === 'overlay')?.clips ?? [];
      expect(overlayClipsAfterInsert).toHaveLength(2);
      expect(overlayClipsAfterInsert[1]?.range).toEqual({ startTick: 0, endTick: 120_000 });

      await expect(
        call('propose_scene', {
          kind: 'template',
          summary: '非法插入人声轨',
          templateId: 'canvas_blueprint_orbit',
          trackId: 'voice',
          startTick: 0,
        }),
      ).rejects.toThrow('模板须插入主画面轨或叠加轨');

      // 2. 原位替换主画面轨片段：时间范围不变、保留原 take 可切回、支持 undo/redo
      const mainBefore = repo.work.tracks
        .find((t) => t.id === 'main')
        ?.clips.find((c) => c.id === 'intro');
      if (!mainBefore) throw new Error('缺少主画测试片段');
      const mainReplace = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '原位替换片头为公式舞台',
          clipId: 'intro',
          templateId: 'principle_formula_stage',
          props: {
            title: '核心公式',
            terms: [{ text: 'p(x)/q(x)', tone: 'positive' }],
            beats: [0.3, 1.2],
          },
        }),
      );
      expect(mainReplace.card.status).toBe('pending');
      expect(mainReplace.card.commands.map((c) => c.type)).toEqual(['add_take', 'switch_take']);
      expect(existsSync(join(dir, mainReplace.stagingPath))).toBe(true);

      editor.review(mainReplace.card.cardId, 'accept');
      const mainAfter = repo.work.tracks
        .find((t) => t.id === 'main')
        ?.clips.find((c) => c.id === 'intro');
      expect(mainAfter?.range).toEqual(mainBefore.range);
      expect(mainAfter?.takes).toHaveLength(2);
      expect(mainAfter?.takes[0]?.id).toBe('take-1');
      expect(mainAfter?.activeTakeId).not.toBe('take-1');
      const newTakeId = mainAfter?.activeTakeId;
      const promotedPath = mainReplace.stagingPath.replace('scenes/.staging/', 'scenes/');
      expect(existsSync(join(dir, mainReplace.stagingPath))).toBe(false);
      expect(existsSync(join(dir, promotedPath))).toBe(true);

      // 创作者可随时切回原 take
      editor.command({ type: 'switch_take', clipId: 'intro', takeId: 'take-1' });
      expect(
        repo.work.tracks.find((t) => t.id === 'main')?.clips.find((c) => c.id === 'intro')
          ?.activeTakeId,
      ).toBe('take-1');

      // undo 回退切回，再 undo 回退替换，再 redo 恢复模板 take
      editor.history('undo');
      editor.history('undo');
      const mainUndone = repo.work.tracks
        .find((t) => t.id === 'main')
        ?.clips.find((c) => c.id === 'intro');
      expect(mainUndone?.takes).toHaveLength(1);
      expect(mainUndone?.activeTakeId).toBe('take-1');

      editor.history('redo');
      const mainRedone = repo.work.tracks
        .find((t) => t.id === 'main')
        ?.clips.find((c) => c.id === 'intro');
      expect(mainRedone?.takes).toHaveLength(2);
      expect(mainRedone?.activeTakeId).toBe(newTakeId);

      // 3. 原位替换叠加轨片段
      const overlayBefore = repo.work.tracks
        .find((t) => t.id === 'overlay')
        ?.clips.find((c) => c.id === 'overlay-badge');
      const overlayReplace = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '原位替换叠加角标',
          clipId: 'overlay-badge',
          templateId: 'canvas_blueprint_orbit',
          takeLabel: '蓝图叠加版',
        }),
      );
      editor.review(overlayReplace.card.cardId, 'accept');
      const overlayAfter = repo.work.tracks
        .find((t) => t.id === 'overlay')
        ?.clips.find((c) => c.id === 'overlay-badge');
      expect(overlayAfter?.range).toEqual(overlayBefore?.range);
      expect(overlayAfter?.takes).toHaveLength(2);
      expect(overlayAfter?.takes[1]?.label).toBe('蓝图叠加版');
      expect(overlayAfter?.activeTakeId).toBe(overlayAfter?.takes[1]?.id);

      // 4. 拒绝 / 撤回 / 取代后暂存文件与快照清理干净，且原 clip take 不受影响
      const takesBeforeCancel =
        repo.work.tracks.find((t) => t.id === 'main')?.clips.find((c) => c.id === 'intro')?.takes
          .length ?? 0;

      const toReject = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '待拒绝替换',
          clipId: 'intro',
          templateId: 'canvas_chapter_title',
        }),
      );
      expect(existsSync(join(dir, toReject.stagingPath))).toBe(true);
      editor.review(toReject.card.cardId, 'reject');
      expect(existsSync(join(dir, toReject.stagingPath))).toBe(false);

      const toWithdraw = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '待撤回替换',
          clipId: 'intro',
          templateId: 'canvas_chapter_title',
        }),
      );
      expect(existsSync(join(dir, toWithdraw.stagingPath))).toBe(true);
      await call('withdraw_change_card', {
        cardId: toWithdraw.card.cardId,
        reason: '改用其他模板',
      });
      expect(existsSync(join(dir, toWithdraw.stagingPath))).toBe(false);

      const toSupersede = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '初版替换',
          clipId: 'intro',
          templateId: 'canvas_chapter_title',
        }),
      );
      const superseder = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '新版替换取代初版',
          clipId: 'intro',
          templateId: 'canvas_metric_hero',
          supersedesCardId: toSupersede.card.cardId.slice(0, 8),
        }),
      );
      expect(log.card(toSupersede.card.cardId).card.status).toBe('superseded');
      expect(existsSync(join(dir, toSupersede.stagingPath))).toBe(false);
      expect(existsSync(join(dir, superseder.stagingPath))).toBe(true);
      editor.review(superseder.card.cardId, 'reject');
      expect(existsSync(join(dir, superseder.stagingPath))).toBe(false);
      expect(readdirSync(stagingDir)).toEqual([]);
      expect(readdirSync(snapshotsDir)).toEqual([]);
      expect(
        repo.work.tracks.find((t) => t.id === 'main')?.clips.find((c) => c.id === 'intro')?.takes
          .length,
      ).toBe(takesBeforeCancel);

      // 5. 锁定片段（整段锁与元素锁）及人声轨片段拒绝原位替换并给中文原因
      editor.command({ type: 'lock_clip', clipId: 'screen-demo' });
      await expect(
        call('propose_scene', {
          kind: 'template',
          summary: '替换已锁片段',
          clipId: 'screen-demo',
          templateId: 'canvas_blueprint_orbit',
        }),
      ).rejects.toThrow(/screen-demo.*定稿锁锁定/);

      editor.command({ type: 'lock_clip', clipId: 'intro', elementId: 'card' });
      await expect(
        call('propose_scene', {
          kind: 'template',
          summary: '替换含锁定元素片段',
          clipId: 'intro',
          templateId: 'canvas_blueprint_orbit',
        }),
      ).rejects.toThrow(/定稿锁定元素.*card/);

      await expect(
        call('propose_scene', {
          kind: 'template',
          summary: '替换人声轨片段',
          clipId: 'nar-1',
          templateId: 'canvas_blueprint_orbit',
        }),
      ).rejects.toThrow('模板只能原位替换主画面轨或叠加轨上的片段');
    } finally {
      repo.close();
    }
  });

  it('propose_timeline_edit 复用待审卡暂存文件时，无 supersedesCardId 报错提示短 ID，传 supersedesCardId 可安全接管', async () => {
    const { dir, repo, log, editor, call } = createHarness('work-staging-takeover');
    try {
      const stagingDir = join(dir, 'scenes/.staging');
      const snapshotsDir = join(dir, '.linetest/staged-snapshots');

      // 1. 场景 A：新卡传 supersedesCardId 接管旧卡暂存文件并接受转正
      const oldCard = SceneBranches.template.output.parse(
        await call('propose_scene', {
          kind: 'template',
          summary: '先暂存到片尾的模板',
          templateId: 'canvas_blueprint_orbit',
          startTick: 360_000,
        }),
      );
      const oldShortId = formatShortCardId(oldCard.card.cardId);

      // 未传 supersedesCardId -> 拒绝，并明确提示可用 supersedesCardId 取代 #xxxxxxxx
      await expect(
        call('propose_timeline_edit', {
          summary: '未取代直接复用暂存文件',
          commands: [
            {
              type: 'add_take',
              clipId: 'intro',
              take: {
                id: 'takeover-1',
                label: '接管版',
                payload: {
                  kind: 'custom_scene',
                  path: oldCard.stagingPath,
                  runtime: 'canvas2d',
                  props: {},
                },
              },
            },
            { type: 'switch_take', clipId: 'intro', takeId: 'takeover-1' },
          ],
          stagingScenePaths: [oldCard.stagingPath],
        }),
      ).rejects.toThrow(
        `暂存文件已关联待审卡 ${oldShortId}，可用 supersedesCardId 取代 ${oldShortId}`,
      );

      // 传入 supersedesCardId -> 允许接管，旧卡转 superseded 且暂存文件保留给新卡
      const takeover = await call('propose_timeline_edit', {
        summary: '取代旧卡并接管其暂存文件到片头',
        supersedesCardId: oldShortId,
        commands: [
          {
            type: 'add_take',
            clipId: 'intro',
            take: {
              id: 'takeover-1',
              label: '接管版',
              payload: {
                kind: 'custom_scene',
                path: oldCard.stagingPath,
                runtime: 'canvas2d',
                props: {},
              },
            },
          },
          { type: 'switch_take', clipId: 'intro', takeId: 'takeover-1' },
        ],
        stagingScenePaths: [oldCard.stagingPath],
      });

      expect(takeover.card.status).toBe('pending');
      expect(takeover.card.supersedesCardId).toBe(oldCard.card.cardId);
      expect(log.card(oldCard.card.cardId).card.status).toBe('superseded');
      expect(existsSync(join(dir, oldCard.stagingPath))).toBe(true);
      expect(readdirSync(snapshotsDir)).toHaveLength(1);

      // 接管后的卡可正常接受并转正到 scenes/
      editor.review(takeover.card.cardId, 'accept');
      const promoted = oldCard.stagingPath.replace('scenes/.staging/', 'scenes/');
      expect(existsSync(join(dir, oldCard.stagingPath))).toBe(false);
      expect(existsSync(join(dir, promoted))).toBe(true);
      expect(readdirSync(snapshotsDir)).toEqual([]);

      // 2. 场景 B：接管后若新卡被拒绝，暂存文件与快照一并彻底清理
      const oldCard2 = await call('propose_custom_scene', {
        summary: '待接管后拒绝的自定义画面',
        clipId: 'intro',
        takeId: 'svg-old-2',
        label: '旧版',
        fileName: 'takeover-reject.ts',
        runtime: 'svg',
        code: VALID_SVG_SCENE,
        props: {},
      });
      const takeover2 = await call('propose_timeline_edit', {
        summary: '接管暂存文件用于叠加轨',
        supersedesCardId: oldCard2.card.cardId,
        commands: [
          {
            type: 'add_take',
            clipId: 'overlay-badge',
            take: {
              id: 'svg-takeover-2',
              label: '接管版 2',
              payload: {
                kind: 'custom_scene',
                path: oldCard2.stagingPath,
                runtime: 'svg',
                props: {},
              },
            },
          },
          { type: 'switch_take', clipId: 'overlay-badge', takeId: 'svg-takeover-2' },
        ],
        stagingScenePaths: [oldCard2.stagingPath],
      });
      expect(existsSync(join(dir, oldCard2.stagingPath))).toBe(true);
      editor.review(takeover2.card.cardId, 'reject');
      expect(existsSync(join(dir, oldCard2.stagingPath))).toBe(false);
      expect(readdirSync(stagingDir)).toEqual([]);
      expect(readdirSync(snapshotsDir)).toEqual([]);
    } finally {
      repo.close();
    }
  });
});
