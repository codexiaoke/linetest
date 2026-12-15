import { expect, it, vi } from 'vitest';
import { formatShortCardId, WORK_VISUAL_THEME_PRESETS } from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../../../acp-bridge/compact-tools.js';
import {
  applyFixture,
  currentWork,
  voiceClip,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';
import {
  add,
  addWords,
  anchor,
  asset,
  cardUndoHarness as harness,
  editText,
  lock,
  remove,
  words,
} from './card-undo-helpers.js';

it('换肤卡按卡撤销同时还原主题与风格来源，保留后续独立修改', async () => {
  await withMediaWork(async (host) => {
    const { accept, review, edit } = harness(host);
    const before = currentWork(host);
    const command = {
      type: 'apply_style_kit',
      styleKitId: 'style_deep_space',
      visualTheme: WORK_VISUAL_THEME_PRESETS[0].theme,
    };
    const id = await accept(command);
    expect(currentWork(host).templateContext).toEqual({ styleKitId: command.styleKitId });
    await accept(add);
    await review(id, 'undo');
    const restored = currentWork(host);
    expect(restored.visualTheme).toEqual(before.visualTheme);
    expect(restored).not.toHaveProperty('templateContext');
    expect(restored.tracks.flatMap((t) => t.clips).map((c) => c.id)).toEqual(['line']);
    await host.dispatch({ type: 'command', command: lock });
    expect((await edit(command)).card.status).toBe('blocked_by_lock');
  });
});

it('导演只能删空轨，删轨可按原位置撤销，不能删唯一主画或通过先删除片段绕过锁', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, accept } = harness(host);
    const before = currentWork(host);
    await expect(edit({ ...remove, trackId: 'main' })).rejects.toThrow('主画轨');
    const { card } = await edit(remove);
    expect(card.commandContext).toEqual([{ commandIndex: 0, trackTitle: '叠加层' }]);
    await review(card.cardId);
    expect(currentWork(host).tracks.some((t) => t.id === 'overlay')).toBe(false);
    await review(card.cardId, 'undo');
    expect(currentWork(host)).toEqual(before);
    await accept(add);
    const del = { ...remove, trackId: 'voice' };
    await expect(edit(del)).rejects.toThrow('空轨道');
    await host.dispatch({ type: 'command', command: lock });
    const blocked = await edit({ type: 'remove_clip', clipId: 'line' }, del);
    expect(blocked.card.status).toBe('blocked_by_lock');
    await expect(review(blocked.card.cardId)).rejects.toThrow('定稿');
  });
});

it('导演改字保留匹配的词锚并在卡和工具回执提示解除旧配音，副文不影响录音', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, accept } = harness(host);
    applyFixture(host, { type: 'register_asset', asset });
    const payload = {
      kind: 'narration',
      assetId: asset.id,
      text: '甲乙',
      words,
      sourceRange: { startTick: 0, endTick: 240000 },
    };
    await accept({ ...add, clip: { ...add.clip, takes: [{ id: 'a', label: '录音', payload }] } });
    await expect(edit({ ...editText, clearAudio: true })).rejects.toThrow();
    const current = () =>
      currentWork(host).tracks.find((t) => t.id === 'voice')?.clips[0]?.takes[0]?.payload;
    const sub = await edit({ ...editText, text: '甲乙', secondaryText: 'AB' });
    expect(sub.audioWarnings).toBeUndefined();
    await review(sub.card.cardId);
    expect(current()).toEqual({ ...payload, secondaryText: 'AB' });
    const before = currentWork(host);
    const { card, audioWarnings } = await edit(editText);
    expect(audioWarnings?.[0]).toContain('重新配音');
    expect(JSON.stringify(buildCompactMcpToolResult({ card, audioWarnings }))).toContain(
      '重新配音',
    );
    expect(card.commandContext?.[0]).toMatchObject({
      baseText: '甲乙',
      audioWarning: audioWarnings?.[0],
    });
    await review(card.cardId);
    expect(current()).toEqual({
      kind: 'narration',
      text: '甲丙',
      secondaryText: 'AB',
      words: [words[0]],
    });
    await review(card.cardId, 'undo');
    expect(currentWork(host)).toEqual(before);
    await host.dispatch({ type: 'command', command: lock });
    expect((await edit(editText)).card.status).toBe('blocked_by_lock');
  });
});

it.each(['同一对话', '跨对话'])('%s改变正文都不得覆盖制卡时的基线', async (path) => {
  await withMediaWork(async (host) => {
    const { accept, edit, card, review } = harness(host);
    await accept(add);
    const pending = (await edit(editText)).card.cardId;
    const conversationId = host.getSnapshot().session.activeConversationId;
    if (!conversationId) throw Error('缺少原对话');
    if (path === '跨对话') await host.dispatch({ type: 'create_conversation' });
    await accept({ ...editText, text: '新稿' });
    if (path === '跨对话') await host.dispatch({ type: 'select_conversation', conversationId });
    const changed = currentWork(host);
    expect(card(pending).commandContext?.[0]?.baseText).toBe('甲乙');
    for (const action of ['preview', 'accept'] as const)
      await expect(review(pending, action)).rejects.toThrow('这段文字在提卡后被改过，请重新制卡');
    expect(currentWork(host)).toEqual(changed);
    await host.dispatch({ type: 'undo' });
    await review(pending);
    expect(card(pending).status).toBe('accepted');
  });
});

it('同卡多次改字按命令顺序固化正文，跨轨删词提示数量和标题，不报告保留或同卡解除的挂靠', async () => {
  await withMediaWork(async (host) => {
    const { accept, edit, review } = harness(host);
    const follow = (id: string, title: string, cueId = 'w2') => ({
      type: 'add_clip',
      trackId: 'overlay',
      clip: { ...voiceClip(id, title), title, anchor: { ...anchor, cueId } },
    });
    await accept(addWords, follow('a', '气泡'), follow('b', '图例'), follow('c', '箭头', 'w1'));
    expect(
      (await edit({ ...editText, text: '甲乙', secondaryText: 'AB' })).anchorWarnings,
    ).toBeUndefined();
    const result = await edit(editText, { ...editText, text: '甲丁' });
    const warning = result.anchorWarnings?.[0];
    expect(warning).toContain('有 2 个元素挂在被删的词上，接受后会失去挂靠');
    expect(warning).toContain('气泡');
    expect(warning).toContain('图例');
    expect(warning).not.toContain('箭头');
    expect(result.card.commandContext).toMatchObject([
      { baseText: '甲乙', anchorWarning: warning },
      { baseText: '甲丙' },
    ]);
    expect(JSON.stringify(buildCompactMcpToolResult(result))).toContain(warning);
    const fixed = await edit(editText, { type: 'set_anchor', clipId: 'b', anchor: null });
    expect(fixed.anchorWarnings?.[0]).toContain('有 1 个元素');
    expect(fixed.anchorWarnings?.[0]).not.toContain('图例');
    await review(result.card.cardId);
    const { view } = host.getSnapshot();
    if (view.status !== 'base') throw Error('缺少时间轴');
    expect(view.timeline.unresolved.map((a) => a.clipId)).toEqual(['a', 'b']);
  });
});

it('按接受顺序列出全部冲突短号，包括改回原值的卡；撤销不带走无关轨道', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, accept, request, card } = harness(host);
    const before = currentWork(host);
    const first = await accept(add);
    const second = await accept(editText);
    const third = (await edit({ ...editText, text: '甲乙' })).card.cardId;
    await review(third);
    const independent = await accept(remove);
    const reason =
      '后面的修改改过同样的内容，先撤销 ' + [third, second].map(formatShortCardId).join('、');
    expect(card(first).undoBlockedReason).toBe(reason);
    await expect(review(first, 'undo')).rejects.toThrow(reason);
    await expect(request(first)).rejects.toThrow(reason);
    await review(third, 'undo');
    await review(second, 'undo');
    expect(card(first).undoBlockedReason).toBeUndefined();
    await review(first, 'undo');
    expect(currentWork(host)).toEqual({
      ...before,
      tracks: before.tracks.filter((t) => t.id !== 'overlay'),
    });
    await expect(review(first, 'undo')).rejects.toThrow('已撤销');
    expect(card(first).status).toBe('undone');
    await review(independent, 'undo');
    expect(currentWork(host)).toEqual(before);
  });
});

it('自动接受档仍需确认撤销卡，试看隔离；制卡后定稿、同轨修改或重复撤销时重新校验', async () => {
  await withMediaWork(async (host) => {
    const { accept, review, request, card } = harness(host);
    const before = currentWork(host);
    const original = await accept(add);
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const undo = await request(original);
    expect(undo).toMatchObject({ status: 'pending', undoOfCardId: original });
    expect(card(undo.cardId).undoReason).toBe('恢复上一版');
    expect(card(undo.cardId).summary).toBe(`撤销 ${formatShortCardId(original)}：修订台词`);
    const after = currentWork(host);
    await review(undo.cardId, 'preview');
    expect(host.getSnapshot().view).toMatchObject({ status: 'preview', work: before });
    await host.dispatch({ type: 'command', command: lock });
    expect(card(original).undoBlockedReason).toContain('定稿');
    await expect(review(original, 'undo')).rejects.toThrow('定稿');
    await expect(review(undo.cardId)).rejects.toThrow('定稿');
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host)).toEqual(after);
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'approval_required' });
    const next = await accept({ type: 'set_track_audio', trackId: 'voice', gainDb: -3 });
    await expect(review(undo.cardId)).rejects.toThrow(formatShortCardId(next));
    await review(next, 'undo');
    await review(undo.cardId);
    expect(currentWork(host)).toEqual(before);
    expect(card(original).status).toBe('undone');
    expect(card(undo.cardId).status).toBe('accepted');
    await expect(request(undo.cardId)).rejects.toThrow(
      '撤销卡不能再撤销，如需恢复原修改请让用户用撤销快捷键或重新制卡',
    );
    expect(host.getSnapshot().session.messages.at(-1)?.items[0]).toMatchObject({
      text: '已撤销 ' + formatShortCardId(original),
    });
    await expect(request(original)).rejects.toThrow('已撤销');
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host)).toEqual(after);
    expect(card(original).status).toBe('accepted');
    expect(card(undo.cardId).status).toBe('undone');
    await host.dispatch({ type: 'redo' });
    expect(currentWork(host)).toEqual(before);
    expect(card(original).status).toBe('undone');
  });
});

it.each(['按钮', '跨对话快捷键', '接受另一张撤销卡'])(
  '%s撤销原卡时让未决撤销卡永久失效并保留导演理由',
  async (path) => {
    await withMediaWork(async (host, directory) => {
      const { accept, review, request, card } = harness(host);
      const original = await accept(add);
      const pending = (await request(original)).cardId;
      const conversationId = host.getSnapshot().session.activeConversationId;
      if (!conversationId) throw Error('缺少原对话');
      if (path === '跨对话快捷键') {
        await host.dispatch({ type: 'create_conversation' });
        await host.dispatch({ type: 'undo' });
        await host.dispatch({ type: 'select_conversation', conversationId });
      } else if (path === '按钮') await review(original, 'undo');
      else await review((await request(original)).cardId);
      expect(card(pending)).toMatchObject({
        status: 'withdrawn',
        withdrawnReason: '原修改已被撤销',
        undoReason: '恢复上一版',
      });
      await expect(review(pending)).rejects.toThrow('已撤回');
      await host.dispatch({ type: path === '跨对话快捷键' ? 'redo' : 'undo' });
      expect(card(original).status).toBe('accepted');
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      await host.dispatch({ type: 'select_conversation', conversationId });
      expect(card(pending)).toMatchObject({ status: 'withdrawn', undoReason: '恢复上一版' });
    });
  },
);

it('通用撤销重做与卡同步，写盘失败不动卡或历史，新分支清空重做，重开只保留记录', async () => {
  await withMediaWork(async (host, directory) => {
    const { accept, review, card } = harness(host);
    const original = await accept(add);
    const before = currentWork(host);
    const second = await accept(editText);
    const repo = host['current']?.editor.repo;
    if (!repo) throw new Error('缺少作品');
    const failed = vi.spyOn(repo, 'save').mockImplementationOnce(() => {
      throw new Error('模拟失败');
    });
    await expect(review(second, 'undo')).rejects.toThrow('模拟失败');
    failed.mockRestore();
    expect(card(second).status).toBe('accepted');
    await host.dispatch({ type: 'undo' });
    expect(currentWork(host)).toEqual(before);
    expect(card(second).status).toBe('undone');
    await expect(review(second, 'undo')).rejects.toThrow('已撤销');
    await host.dispatch({ type: 'redo' });
    await review(second, 'undo');
    expect(currentWork(host)).toEqual(before);
    await host.dispatch({ type: 'undo' });
    await host.dispatch({ type: 'undo' });
    await accept(remove);
    expect(host.getSnapshot().redoCount).toBe(0);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(card(second).status).toBe('undone');
    expect(card(original).undoBlockedReason).toContain('本次打开作品');
    await expect(review(original, 'undo')).rejects.toThrow('本次打开作品');
    expect(
      host
        .getSnapshot()
        .session.messages.some((m) =>
          m.items.some(
            (i) => i.kind === 'text' && i.text === '已撤销 ' + formatShortCardId(second),
          ),
        ),
    ).toBe(true);
  });
});

it('切换对话后通用撤销只更新原对话的卡和记录，不能从别的对话提出撤销', async () => {
  await withMediaWork(async (host) => {
    const { accept, request, card } = harness(host);
    const id = await accept(add);
    const conversationId = host.getSnapshot().session.activeConversationId;
    if (!conversationId) throw Error('缺少原对话');
    await host.dispatch({ type: 'create_conversation' });
    await expect(request(id)).rejects.toThrow('当前会话');
    await host.dispatch({ type: 'undo' });
    expect(host.getSnapshot().session.messages).toEqual([]);
    await host.dispatch({ type: 'select_conversation', conversationId });
    expect(card(id).status).toBe('undone');
    await host.dispatch({ type: 'redo' });
    expect(card(id).status).toBe('accepted');
    expect(card(id).undoBlockedReason).toBeUndefined();
  });
});

it('还原片段保留后来插到该轨前面的新轨位置，不能留下失去目标的用户批注', async () => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    const original = await accept(add);
    const oldOrder = currentWork(host).tracks.map((t) => t.id);
    const insert = await accept({
      type: 'add_track',
      track: { kind: 'overlay', id: 'new', title: '新轨' },
      index: 3,
    });
    await review(original, 'undo');
    oldOrder.splice(3, 0, 'new');
    expect(currentWork(host).tracks.map((t) => t.id)).toEqual(oldOrder);
    await host.dispatch({ type: 'undo' });
    await review(insert, 'undo');
    await host.dispatch({
      type: 'command',
      command: {
        type: 'add_annotation',
        annotation: { id: 'note', clipId: 'line', atTick: 30000, text: '核对', status: 'open' },
      },
    });
    await expect(review(original, 'undo')).rejects.toThrow('批注');
  });
});

it.each(['片段', '特效', '原语动作', '批注'])(
  '后卡用%s引用前卡的片段，撤销须准确点名',
  async (kind) => {
    await withMediaWork(async (host) => {
      const { accept, review, card } = harness(host);
      const original = await accept(addWords);
      const clip = voiceClip('follower', '提示');
      if (kind === '片段') clip.anchor = anchor;
      if (kind === '特效')
        clip.effects.push({
          id: 'gain',
          kind: 'gain',
          gainDb: -3,
          range: { startTick: 0, endTick: 2000 },
          anchor,
        });
      if (kind === '原语动作')
        clip.takes = [
          {
            id: 'a',
            label: '公式',
            payload: {
              kind: 'primitive_scene',
              objects: [{ id: 'eq', kind: 'math_formula', latex: 'x' }],
              actions: [
                {
                  id: 'glow',
                  kind: 'highlight',
                  targetId: 'eq',
                  durationTicks: 2000,
                  timing: { anchor },
                  params: {},
                },
              ],
            },
          },
        ];
      const later = await accept(
        kind === '批注'
          ? {
              type: 'add_annotation',
              annotation: {
                id: 'note',
                clipId: 'line',
                atTick: 30000,
                text: '核对',
                status: 'open',
              },
            }
          : { type: 'add_clip', trackId: 'overlay', clip },
      );
      expect(card(original).undoBlockedReason).toContain(formatShortCardId(later));
      await expect(review(original, 'undo')).rejects.toThrow(formatShortCardId(later));
      await review(later, 'undo');
      await review(original, 'undo');
    });
  },
);
