import { expect, it, vi } from 'vitest';
import { formatShortCardId, EditProposalSchema } from '@linetest/contracts';
import {
  applyFixture,
  currentWork,
  voiceClip,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';
import { add, asset, cardUndoHarness as harness, lock, remove } from './card-undo-helpers.js';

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
    const shot = (clipId: string) => ({
      ...add,
      trackId: 'main',
      clip: voiceClip(clipId, clipId, clipId === 'left' ? 0 : 228000),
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
    const editor = host['current']?.editor;
    if (!editor) throw Error('缺少作品编辑器');
    const change = editor.propose(
      EditProposalSchema.parse({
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
    );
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
