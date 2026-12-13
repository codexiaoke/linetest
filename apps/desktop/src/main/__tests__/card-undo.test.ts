import { expect, it, vi } from 'vitest';
import { formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import { buildCompactMcpToolResult } from '../../acp-bridge/compact-tools.js';
import type { WorkbenchHostController } from '../workbench-controller.js';
import {
  reviewVersion,
  applyFixture,
  callDirector,
  currentWork,
  voiceClip,
  withMediaWork,
} from './media-fixtures.js';

function harness(host: WorkbenchHostController) {
  const edit = async (...commands: unknown[]) =>
    VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', { summary: '修订台词', commands }),
    );
  const review = (cardId: string, action: 'undo' | 'accept' | 'reject' | 'preview' = 'accept') =>
    host.dispatch({
      type: 'review_card',
      cardId,
      action,
      reviewVersion: reviewVersion(host, cardId),
    });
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
const words = [
  { id: 'w1', text: '甲', startTick: 0, endTick: 100 },
  { id: 'w2', text: '乙', startTick: 110, endTick: 210 },
];
const anchor = { targetClipId: 'line', cueId: 'w2', offsetTicks: 0 };
const asset = {
  id: 'record',
  kind: 'audio',
  sha256: '1'.repeat(64),
  location: { kind: 'archived', path: 'assets/captures/voice.wav' },
  licenseStatus: 'owned',
} as const;
const addWords = {
  ...add,
  clip: {
    ...add.clip,
    takes: [{ id: 'a', label: '原稿', payload: { kind: 'narration', text: '甲乙', words } }],
  },
};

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

const transition = {
  id: 'fade',
  kind: 'fade',
  durationTicks: 12000,
  fromClipId: 'left',
  toClipId: 'right',
} as const;
it.each(['left', 'right'])('转场两端都依赖前卡，阻止单撤 %s 片段', async (id) => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    const other = id === 'left' ? 'right' : 'left';
    const shot = (id: string) => ({
      ...add,
      trackId: 'main',
      clip: voiceClip(id, id, id === 'left' ? 0 : 228000),
    });
    await accept(shot(other));
    const target = await accept(shot(id));
    const fade = await accept({ type: 'add_transition', transition });
    await expect(review(target, 'undo')).rejects.toThrow(formatShortCardId(fade));
    await review(fade, 'undo');
    await review(target, 'undo');
  });
});

it('还原混音会改变后来定稿的音频闪避时拦截', async () => {
  await withMediaWork(async (host) => {
    const { accept, review, card } = harness(host);
    applyFixture(host, { type: 'register_asset', asset });
    await accept({
      ...add,
      trackId: 'audio',
      clip: {
        ...add.clip,
        takes: [
          {
            id: 'a',
            label: '底乐',
            payload: { kind: 'media', stream: 'audio', assetId: asset.id },
          },
        ],
      },
    });
    const mix = await accept({
      type: 'set_audio_mix',
      audioMix: { duckingEnabled: false, duckingGainDb: -14 },
    });
    await host.dispatch({ type: 'command', command: lock });
    expect(card(mix).undoBlockedReason).toContain('定稿锁');
    await expect(review(mix, 'undo')).rejects.toThrow('定稿锁');
    await host.dispatch({ type: 'undo' });
    await review(mix, 'undo');
    expect(currentWork(host).audioMix).toBeUndefined();
  });
});

it('手动编辑冲突与还原后作品校验失败分别说明原因', async () => {
  await withMediaWork(async (host) => {
    const { accept, review, card } = harness(host);
    await accept({ ...add, trackId: 'main', clip: voiceClip('left', '左', 0) });
    const id = await accept({ ...add, trackId: 'main', clip: voiceClip('right', '右', 228000) });
    applyFixture(host, { type: 'edit_take', clipId: 'right', takeId: 'a', text: '右边' });
    expect(card(id).undoBlockedReason).toContain('手动编辑或其他操作');
    await host.dispatch({ type: 'undo' });
    applyFixture(host, { type: 'add_transition', transition });
    await expect(review(id, 'undo')).rejects.toThrow(/作品校验失败.*转场引用的片段或音效未登记/);
    expect(currentWork(host).transitions).toEqual([transition]);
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

const setTitle = (value: string) => ({
  type: 'set_variable',
  variable: { id: 'title', label: '标题', value },
});
const heading = { kind: 'callout_card', id: 'h', title: { $var: 'title' }, body: '内容' };
const formula = { kind: 'math_formula', id: 'eq', latex: 'a' };
const board = {
  type: 'add_clip',
  trackId: 'main',
  clip: {
    id: 'board',
    title: '黑板',
    range: { startTick: 0, endTick: 60000 },
    activeTakeId: 'a',
    takes: [
      {
        id: 'a',
        label: '画面',
        payload: { kind: 'primitive_scene', objects: [heading, formula], actions: [] },
      },
    ],
  },
};
const update = (object: object) => ({
  type: 'update_primitive',
  clipId: 'board',
  takeId: 'a',
  object,
});
const version = (id: string) => ({
  type: 'set_cut',
  cut: { id, title: '短版' + id, segments: [{ startTick: 0, endTick: 60000 }] },
});

it('移除标题绑定后改值，撤销移除会恢复不同的值，须先撤销改值卡', async () => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    await accept(setTitle('原价'), board);
    const literal = await accept(update({ ...heading, title: '原价' }));
    const changed = await accept(setTitle('现价'));
    await expect(review(literal, 'undo')).rejects.toThrow(formatShortCardId(changed));
    await review(changed, 'undo');
    await review(literal, 'undo');
  });
});

it('只改同候选的公式或同一对象的其他字段，不阻挡撤销标题变量', async () => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    await accept(setTitle('原价'), board);
    const price = await accept(setTitle('现价'));
    await accept(update({ ...formula, latex: 'b' }), update({ ...heading, body: '说明' }));
    await review(price, 'undo');
    expect(currentWork(host).variables).toEqual([setTitle('原价').variable]);
  });
});

it('撤销会使精华版越界时须点名清单和关联卡，仍有足够时长时放行', async () => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    const source = await accept(add);
    const cut = await accept(version('A'));
    await expect(review(source, 'undo')).rejects.toThrow(
      new RegExp('短版A.*' + formatShortCardId(cut)),
    );
    await accept(setTitle('原价'), board);
    await review(source, 'undo');
    expect(currentWork(host).cuts).toEqual([version('A').cut]);
  });
});

it.each([true, false])(
  '分卡新建与乱序撤销交替进行，恢复原有变量和精华版字段，原有空表 %s',
  async (tables) => {
    await withMediaWork(async (host) => {
      const { accept, review } = harness(host);
      await accept(add);
      if (tables) host['current']?.editor.edit({ ...currentWork(host), variables: [], cuts: [] });
      const before = currentWork(host);
      const a = await accept(setTitle('A'), version('A'));
      const b = await accept(
        { type: 'set_variable', variable: { id: 'q', label: '副标题', value: 'B' } },
        version('B'),
      );
      await review(a, 'undo');
      const c = await accept(
        { type: 'set_variable', variable: { id: 'r', label: '说明', value: 'C' } },
        version('C'),
      );
      await review(b, 'undo');
      await review(c, 'undo');
      expect(currentWork(host)).toStrictEqual(before);
    });
  },
);

it('混合卡清单过期后继续刷新元素锁和影响范围，保留原始基线并提示重新制卡', async () => {
  await withMediaWork(async (host) => {
    const { edit, accept, card, review } = harness(host);
    await accept(setTitle('原价'), board);
    const pending = (await edit(version('A'), setTitle('现价'))).card;
    await accept(version('A'));
    await host.dispatch({
      type: 'command',
      command: { type: 'lock_clip', clipId: 'board', elementId: 'h' },
    });
    const stale = card(pending.cardId);
    expect(stale.status).toBe('blocked_by_lock');
    expect(stale.planError).toMatch(/精华版.*重新制卡/);
    expect(stale.commandContext).toMatchObject([
      { baseCut: null },
      { baseVariable: setTitle('原价').variable, affectedClips: [{ locked: true }] },
    ]);
    await expect(review(pending.cardId)).rejects.toThrow(/重新制卡/);
    await host.dispatch({ type: 'undo' });
    expect(card(pending.cardId).status).toBe('pending');
    expect(card(pending.cardId).planError).toBeTruthy();
    await host.dispatch({ type: 'undo' });
    expect(card(pending.cardId).planError).toBeUndefined();
    await review(pending.cardId);
  });
});

it('删除卡等候期间同名变量被重建，旧卡调参、试看和接受均拒绝', async () => {
  await withMediaWork(async (host) => {
    const { accept, review, edit } = harness(host);
    const removeTitle = { type: 'remove_variable', variableId: 'title' };
    await accept(setTitle('旧标题'));
    const deletion = (await edit(removeTitle)).card;
    const change = VideoToolSchemas.propose_timeline_edit.output.parse(
      await callDirector(host, 'propose_timeline_edit', {
        summary: '修改标题',
        commands: [setTitle('标题甲')],
        tunableParams: [
          {
            id: 'caption',
            label: '标题',
            commandIndex: 0,
            fieldPath: ['variable', 'value'],
            kind: 'enum',
            options: ['标题甲', '标题乙'],
            value: '标题甲',
          },
        ],
      }),
    ).card;
    await accept(removeTitle);
    await expect(review(deletion.cardId)).rejects.toThrow(/变量.*重新制卡/);
    await accept(setTitle('新标题'));
    await expect(
      host.dispatch({
        type: 'tune_card',
        cardId: change.cardId,
        paramId: 'caption',
        value: '标题乙',
      }),
    ).rejects.toThrow(/变量.*重新制卡/);
    for (const { cardId } of [deletion, change]) {
      await expect(review(cardId, 'preview')).rejects.toThrow(/变量.*重新制卡/);
      await expect(review(cardId)).rejects.toThrow(/变量.*重新制卡/);
    }
    expect(currentWork(host).variables).toEqual([setTitle('新标题').variable]);
  });
});

it('单独撤销延长卡不得使后来添加的时间段批注超出片尾', async () => {
  await withMediaWork(async (host) => {
    const { accept, review } = harness(host);
    applyFixture(host, { ...add, clip: voiceClip('first', '开头', 0) });
    const extension = await accept({ ...add, clip: voiceClip('tail', '后半', 240000) });
    for (const atTick of [300000, 180000]) {
      const annotation = {
        id: 'note' + atTick,
        atTick,
        durationTicks: 120000,
        text: '检查片尾',
        status: 'open',
      };
      applyFixture(host, { type: 'add_annotation', annotation });
      await expect(review(extension, 'undo')).rejects.toThrow('批注');
      expect(currentWork(host).annotations).toEqual([annotation]);
      await host.dispatch({ type: 'undo' });
    }
    await review(extension, 'undo');
    expect(currentWork(host).tracks.flatMap((t) => t.clips)).toHaveLength(1);
  });
});
