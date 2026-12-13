import { expect, it, vi } from 'vitest';
import { formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../acp-bridge/compact-tools.js';
import type { WorkbenchHostController } from '../workbench-controller.js';
import { callDirector, currentWork, voiceClip, withMediaWork } from './media-fixtures.js';

function harness(host: WorkbenchHostController) {
  const edit = async (...commands: unknown[]) =>
    VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', { summary: '修订台词', commands }),
    );
  const review = (cardId: string, action: 'undo' | 'accept' | 'reject' | 'preview' = 'accept') =>
    host.dispatch({ type: 'review_card', cardId, action });
  const accept = async (...commands: unknown[]) => {
    const { card } = await edit(...commands);
    await review(card.cardId);
    return card.cardId;
  };
  const request = async (id: string) =>
    VideoToolSchemas.withdraw_change_card.output.parse(
      await callDirector(host, 'withdraw_change_card', {
        cardId: formatShortCardId(id),
        reason: '恢复上一版',
      }),
    );
  const card = (id: string) => {
    for (const m of host.getSnapshot().session.messages)
      for (const item of m.items)
        if (item.kind === 'modification' && item.card.cardId === id) return item.card;
    throw Error('未找到修改卡');
  };
  return { edit, review, accept, request, card };
}

const add = { type: 'add_clip', trackId: 'voice', clip: voiceClip('line', '甲乙') };
const editText = { type: 'edit_take', clipId: 'line', takeId: 'a', text: '甲丙' };
const remove = { type: 'remove_track', trackId: 'overlay' };
const lock = { type: 'lock_clip', clipId: 'line' } as const;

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
    const asset = {
      id: 'record',
      kind: 'audio',
      sha256: '1'.repeat(64),
      location: { kind: 'archived', path: 'assets/captures/voice.wav' },
      licenseStatus: 'owned',
    } as const;
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    const words = [
      { id: 'w1', text: '甲', startTick: 0, endTick: 100 },
      { id: 'w2', text: '乙', startTick: 110, endTick: 210 },
    ];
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
      text: '甲乙',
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

it('按接受顺序列出全部冲突短号，包括改回原值的卡；撤销不带走无关轨道', async () => {
  await withMediaWork(async (host) => {
    const { edit, review, accept, request, card } = harness(host);
    const before = currentWork(host);
    const first = await accept(add);
    const third = (await edit({ ...editText, text: '甲乙' })).card.cardId;
    const second = await accept(editText);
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

it('撤销新增主轨会失去最后一条主轨时，提醒先撤销后来的删轨卡', async () => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    const extra = await accept({
      type: 'add_track',
      track: { kind: 'main', id: 'extra', title: '另一条主轨' },
    });
    const removed = await accept({ ...remove, trackId: 'main' });
    await expect(review(extra, 'undo')).rejects.toThrow(formatShortCardId(removed));
    await review(removed, 'undo');
    await review(extra, 'undo');
    expect(
      currentWork(host)
        .tracks.filter((t) => t.kind === 'main')
        .map((t) => t.id),
    ).toEqual(['main']);
  });
});

it('清单已撤销、写索引中断时，重开同一会话恢复卡状态和一次撤销记录', async () => {
  await withMediaWork(async (host, directory) => {
    const { accept, review, card } = harness(host);
    const before = currentWork(host);
    const id = await accept(add);
    const index = host['current']?.editor.repo.index;
    if (!index) throw Error('缺少作品索引');
    const fail = vi.spyOn(index, 'syncWork').mockImplementationOnce(() => {
      throw Error('模拟写索引中断');
    });
    await expect(review(id, 'undo')).rejects.toThrow('重新打开');
    fail.mockRestore();
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(currentWork(host)).toEqual(before);
    expect(card(id).status).toBe('undone');
    const messages = host.getSnapshot().session.messages;
    expect(
      messages.filter((m) =>
        m.items.some((i) => i.kind === 'text' && i.text === '已撤销 ' + formatShortCardId(id)),
      ),
    ).toHaveLength(1);
  });
});
