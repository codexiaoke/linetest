import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoEditBranches,
  ModificationCardSchema,
  SceneBranches,
  formatShortCardId,
} from '@linetest/contracts';
import {
  VALID_SVG_SCENE,
  cleanupDirs,
  createLifecycleHarness,
} from './change-card-lifecycle-helpers.js';

const dirs: string[] = [];
const createHarness = (workId?: string) => createLifecycleHarness(dirs, workId);

afterEach(() => cleanupDirs(dirs));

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
});
