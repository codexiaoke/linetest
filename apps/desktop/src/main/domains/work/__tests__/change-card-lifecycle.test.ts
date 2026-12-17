import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ModificationCardSchema, formatShortCardId } from '@linetest/contracts';
import {
  VALID_SVG_SCENE,
  cleanupDirs,
  createLifecycleHarness,
} from './change-card-lifecycle-helpers.js';

const dirs: string[] = [];
const createHarness = (workId?: string) => createLifecycleHarness(dirs, workId);

afterEach(() => cleanupDirs(dirs));

it('取代待审卡后旧卡不可接受、不计入待审数、自动退出试看、清理暂存文件且作品不变', async () => {
  const { dir, repo, log, editor, call } = createHarness('work-supersede');
  try {
    const first = await call('write_scene', {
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
    const second = await call('write_scene', {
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
    const { outline } = await call('inspect_work', {});
    expect(outline?.pendingCardCount).toBe(1);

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
    const cardA = await a.edit({
      summary: 'A 作品待审卡',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
    });
    const cardB = await b.edit({
      summary: 'B 作品待审卡',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
    });

    const trySupersede = (harness: ReturnType<typeof createHarness>, targetId: string) =>
      harness.edit({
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

    const acceptedCard = await a.edit({
      summary: '准备接受',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
    });
    a.editor.review(acceptedCard.card.cardId, 'accept');
    await expect(trySupersede(a, acceptedCard.card.cardId)).rejects.toThrow(/已接受/);

    const withdrawnTarget = await a.edit({
      summary: '准备撤回',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '16:9' }],
    });
    await a.call('edit_timeline', {
      withdrawCardId: withdrawnTarget.card.cardId,
      reason: '策略调整',
    });
    await expect(trySupersede(a, withdrawnTarget.card.cardId)).rejects.toThrow(/已撤回/);

    // 若新提案本身不合法，原待审卡必须保持 pending 不被破坏。
    const healthy = await a.edit({
      summary: '健康待审卡',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '16:9' }],
    });
    await expect(
      a.edit({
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

it('edit_timeline 撤回待审卡、退出试看、回收文件，已接受卡另提撤销卡', async () => {
  const { dir, repo, log, editor, call, edit } = createHarness('work-withdraw');
  try {
    const staged = await call('write_scene', {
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
    const receipt = await call('edit_timeline', {
      withdrawCardId: formatShortCardId(staged.card.cardId),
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
      call('edit_timeline', { withdrawCardId: staged.card.cardId, reason: '再次撤回' }),
    ).rejects.toThrow(/已撤回/);
    expect(() => editor.review(staged.card.cardId, 'accept')).toThrow(/已撤回/);

    // 已接受的卡需单独批准撤销；已拒绝的卡不能撤回。
    const toAccept = await edit({
      summary: '已接受卡',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
    });
    editor.review(toAccept.card.cardId, 'accept');
    const undo = await call('edit_timeline', {
      withdrawCardId: toAccept.card.cardId,
      reason: '想撤回已接受卡',
    });
    expect(undo).toMatchObject({ status: 'pending', undoOfCardId: toAccept.card.cardId });
    expect(repo.work.aspectRatio).toBe('9:16');
    if (!('cardId' in undo)) throw Error('缺少撤销卡');
    editor.review(undo.cardId, 'reject');
    expect(repo.work.aspectRatio).toBe('9:16');

    const toReject = await edit({
      summary: '已拒绝卡',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '16:9' }],
    });
    editor.review(toReject.card.cardId, 'reject');
    await expect(
      call('edit_timeline', { withdrawCardId: toReject.card.cardId, reason: '想撤回已拒绝卡' }),
    ).rejects.toThrow(/已拒绝/);
  } finally {
    repo.close();
  }
});

it('8 位短 ID 唯一时解析成功，匹配多张卡时拒绝取代和撤回，传完整 cardId 可精确命中', async () => {
  const { repo, log, call, edit } = createHarness('work-short-id');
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
      edit({
        summary: '歧义取代',
        commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
        supersedesCardId: '84152d98',
      }),
    ).rejects.toThrow(/匹配到多张修改卡/);
    await expect(
      call('edit_timeline', { withdrawCardId: '#84152d98', reason: '歧义撤回' }),
    ).rejects.toThrow(/匹配到多张修改卡/);
    expect(log.card(cardOne.cardId).card.status).toBe('pending');
    expect(log.card(cardTwo.cardId).card.status).toBe('pending');

    // 传完整 cardId 精确取代卡一、精确撤回卡二。
    const replaced = await edit({
      summary: '精确取代卡一',
      commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
      supersedesCardId: cardOne.cardId,
    });
    expect(log.card(cardOne.cardId).card.status).toBe('superseded');
    expect(log.card(cardOne.cardId).card.supersededByCardId).toBe(replaced.card.cardId);

    await call('edit_timeline', { withdrawCardId: cardTwo.cardId, reason: '精确撤回卡二' });
    expect(log.card(cardTwo.cardId).card.status).toBe('withdrawn');
  } finally {
    repo.close();
  }
});

it('画面、时间轴与旁白可链式取代待审卡，最终只保留最后一张', async () => {
  const { repo, log, call, edit } = createHarness('work-propose-chain');
  try {
    const c1 = await call('write_scene', {
      clipId: 'intro',
      runtime: 'svg',
      code: VALID_SVG_SCENE,
      label: '片头候选',
    });
    const c2 = await edit({
      ops: [{ op: 'update_clip', clipId: 'intro', zoom: { scale: 1.3 } }],
      supersedesCardId: c1.card.cardId,
    });
    const c3 = await call('speak_narration', {
      synthesize: false,
      summary: '新旁白取代特效卡',
      items: [{ clipId: 'nar-1', title: '旁白 v2', text: '更新后的旁白文本' }],
      supersedesCardId: c2.card.cardId.slice(0, 8),
    });
    expect(c3.clipIds).toEqual(['nar-1']);
    const c4 = await edit({
      ops: [{ op: 'set_audio', bgm: { presetId: 'minimal_focus', loopToEnd: true, gainDb: -16 } }],
      supersedesCardId: c3.card.cardId,
    });
    const c5 = await call('write_scene', {
      templateId: 'canvas_blueprint_orbit',
      atSec: 6,
      supersedesCardId: c4.card.cardId,
    });
    const c6 = await call('write_scene', {
      title: '第一幕',
      runtime: 'svg',
      code: VALID_SVG_SCENE,
      atSec: 6,
      durationSec: 3,
      supersedesCardId: c5.card.cardId,
    });
    const c7 = await edit({
      ops: [{ op: 'set_style', aspectRatio: '9:16' }],
      supersedesCardId: c6.card.cardId,
    });
    const c8 = await edit({
      ops: [{ op: 'update_clip', clipId: 'nar-1', durationSec: 5 }],
      supersedesCardId: c7.card.cardId,
    });
    for (const { card } of [c1, c2, c3, c4, c5, c6, c7]) {
      expect(log.card(card.cardId).card.status).toBe('superseded');
    }
    expect(log.card(c8.card.cardId).card.status).toBe('pending');
    const { outline } = await call('inspect_work', {});
    expect(outline?.pendingCardCount).toBe(1);
  } finally {
    repo.close();
  }
});
