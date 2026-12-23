import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  EditProposalSchema,
  type ModificationCard,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { callDirector, tone, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import { sessionCards } from '../index.js';
import { add, change, dubNarration, independent, wholePlanHarness } from './whole-plan-helpers.js';

function cards(session: WorkbenchSnapshot['session']) {
  return session.messages.flatMap(({ items }) =>
    items.flatMap((item) => (item.kind === 'modification' ? [item.card] : [])),
  );
}

function monitor(host: WorkbenchHostController) {
  const frames: { view: string; states: ModificationCard['status'][] }[] = [];
  host.subscribe(({ session, view }) => {
    frames.push({ view: view.status, states: cards(session).map((c) => c.status) });
  });
  return frames;
}

it.each(['auto_accept_edits', 'full_access'] as const)(
  '%s 下独立卡与方案卡的每次工作台广播都只能看到接受终态',
  async (mode) => {
    await withMediaWork(async (host) => {
      const { edit } = wholePlanHarness(host);
      await host.dispatch({ type: 'set_agent_permission_mode', mode });
      const frames = monitor(host);
      expect((await edit(independent, {})).autoAccepted).toBe(true);
      expect((await edit(add)).autoAccepted).toBe(true);
      expect(frames.at(-1)?.states).toEqual(['accepted', 'accepted']);
      expect(frames.flatMap((f) => f.states)).not.toContain('pending');
    });
  },
);

it.each([true, false])(
  '取代试看中的旧卡，自动接受成功=%s 时只广播新旧卡的最终状态',
  async (success) => {
    await withMediaWork(async (host) => {
      const { edit, review } = wholePlanHarness(host);
      const old = await edit(independent, {});
      await review(old, 'preview');
      await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
      const index = host['current']?.editor.repo.index;
      if (!index) throw Error('缺少索引');
      const begin = index.beginReview.bind(index);
      let persisted: string[] = [];
      vi.spyOn(index, 'beginReview').mockImplementationOnce((intent) => {
        persisted = sessionCards(index.messages()).map((c) => c.status);
        if (!success) throw Error('写清单前中断');
        begin(intent);
      });
      const frames = monitor(host);
      const replacement = edit(add, { supersedesCardId: old.cardId });
      if (success) await replacement;
      else await expect(replacement).rejects.toThrow('写清单前中断');
      expect(persisted).toEqual(['superseded', 'pending']);
      const states = success ? ['superseded', 'accepted'] : ['pending', 'withdrawn'];
      expect(frames.filter((f) => f.states.length === 2)).toEqual([{ view: 'base', states }]);
      await edit(independent, {});
      expect(frames.at(-1)?.states.at(2)).toBe('accepted');
    });
  },
);

it('清单已替换后中断仍广播接受终态，重开恢复自动接受标记', async () => {
  await withMediaWork(async (host, directory) => {
    const index = host['current']?.editor.repo.index;
    if (!index) throw Error('缺少索引');
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    vi.spyOn(index, 'syncWork').mockImplementationOnce(() => {
      throw Error('索引中断');
    });
    const frames = monitor(host);
    await expect(wholePlanHarness(host).edit(add)).rejects.toThrow('重新打开');
    expect(frames.filter((f) => f.states.length)).toEqual([{ view: 'base', states: ['accepted'] }]);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(cards(host.getSnapshot().session)[0]).toMatchObject({
      status: 'accepted',
      autoAccepted: true,
    });
  });
});

it('逐项确认、强制审阅、未接受依赖和定稿锁立即广播，人工接受单卡、方案和撤销卡写入 false', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, review, current, whole } = wholePlanHarness(host);
    const editor = host['current']?.editor;
    if (!editor) throw Error('缺少编辑器');
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'approval_required' });
    const frames = monitor(host);
    const single = await edit(independent, {});
    expect(frames.at(-1)?.states).toEqual(['pending']);
    await review(single);
    expect(current(single).autoAccepted).toBe(false);
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    const first = editor.propose(EditProposalSchema.parse({ summary: '旁白', commands: [add] }), {
      requireReview: true,
      plan: '初稿',
    });
    expect(frames.at(-1)?.states.at(-1)).toBe('pending');
    const second = await edit(change);
    expect(second.plan?.dependsOn).toEqual([first.cardId]);
    expect(frames.at(-1)?.states.slice(-2)).toEqual(['pending', 'pending']);
    await whole([first, second]);
    expect([first, second].map((card) => current(card).autoAccepted)).toEqual([false, false]);
    const undo = editor.withdraw(second.cardId, '恢复原稿');
    await review(undo);
    expect(current(undo).autoAccepted).toBe(false);
    await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: 'line' } });
    await edit(change, {});
    expect(frames.at(-1)?.states.at(-1)).toBe('blocked_by_lock');
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect([single, first, second, undo].map((c) => current(c).autoAccepted)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

it('重开旧作品时不推断缺失的接受方式', async () => {
  await withMediaWork(async (host, directory) => {
    const { edit, current, review } = wholePlanHarness(host);
    const card = await edit(independent, {});
    await review(card);
    const log = host['current']?.editor.log;
    if (!log) throw Error('缺少会话');
    const entry = log.card(card.cardId);
    const legacy = { ...entry.card };
    delete legacy.autoAccepted;
    log.replace(log.withCard(entry.message, legacy));
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(current(card)).not.toHaveProperty('autoAccepted');
  });
});

function startWithQueuedSteer(host: WorkbenchHostController) {
  const editor = host['current']?.editor;
  if (!editor) throw Error('缺少作品');
  const { log } = editor;
  log.startTurn('原始输入');
  const steerMessageId = log.add('user', { kind: 'text', text: '甲' });
  const second = log.add('user', { kind: 'text', text: '乙' });
  log.finishTurn('completed');
  log.startTurn('甲', undefined, { steerMessageId, queuedSteerIds: [second] });
  return editor;
}

it.each(['独立卡', '取代卡', '撤销卡'])(
  '待发消息重排中断时%s也回滚，旧卡和内存不变',
  async (kind) => {
    await withMediaWork(async (host) => {
      const { edit, review } = wholePlanHarness(host);
      const old = await edit(independent, {});
      if (kind === '撤销卡') await review(old);
      const { log, repo } = startWithQueuedSteer(host);
      const before = repo.index.messages();
      const move = repo.index.moveMessagesToEnd.bind(repo.index);
      vi.spyOn(repo.index, 'moveMessagesToEnd').mockImplementationOnce((id, ids) => {
        move(id, ids);
        throw Error('重排中断');
      });
      if (kind === '撤销卡') {
        expect(() => host['current']?.editor.withdraw(old.cardId, '回退')).toThrow('重排中断');
      } else {
        await expect(
          edit(add, kind === '取代卡' ? { supersedesCardId: old.cardId } : {}),
        ).rejects.toThrow('重排中断');
      }
      expect(log.state.messages).toEqual(before);
      expect(repo.index.messages()).toEqual(before);
    });
  },
);

it('清单已提交而索引中断，后续重排保留内存中的已接受卡，不重读消息', async () => {
  await withMediaWork(async (host, directory) => {
    const { log, repo } = startWithQueuedSteer(host);
    const { index } = repo;
    await host.dispatch({ type: 'set_agent_permission_mode', mode: 'auto_accept_edits' });
    vi.spyOn(index, 'syncWork').mockImplementationOnce(() => {
      throw Error('索引中断');
    });
    await expect(wholePlanHarness(host).edit(add)).rejects.toThrow('重新打开');
    expect(sessionCards(index.messages())[0]?.status).toBe('pending');
    const accepted = sessionCards(log.state.messages)[0];
    expect(accepted?.status).toBe('accepted');
    const reads = vi.spyOn(index, 'messages');
    log.add('system', { kind: 'text', text: '需要重新打开' });
    expect(sessionCards(log.state.messages)[0]).toBe(accepted);
    expect(reads).not.toHaveBeenCalled();
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(cards(host.getSnapshot().session)[0]?.status).toBe('accepted');
  });
});

it.each(['配音', '场景'])('%s制卡重排失败，条件与固化记录回滚，暂存文件可以回收', async (kind) => {
  await withMediaWork(
    async (host, directory) => {
      const { edit, review } = wholePlanHarness(host);
      await review(await edit(add, {}));
      const { repo, log } = startWithQueuedSteer(host);
      await callDirector(host, 'ask_user', {
        kind: 'confirm',
        purpose: 'start',
        reason: '按刚才的文稿制作片头',
      });
      log.recordSteer('按这个方案制作');
      const { index } = repo;
      const before = index.messages();
      const move = index.moveMessagesToEnd.bind(index);
      let cardId = '';
      vi.spyOn(index, 'moveMessagesToEnd').mockImplementationOnce((id, ids) => {
        move(id, ids);
        const card = index.pendingCards(id)[0];
        if (!card) throw Error('尚未存卡');
        cardId = card.cardId;
        throw Error('重排中断');
      });
      const propose =
        kind === '配音'
          ? dubNarration(host)
          : callDirector(host, 'write_scene', {
              summary: '画面',
              fileName: 'draft.ts',
              runtime: 'svg',
              code: 'export function renderFrame(){return "<svg><text>测试</text></svg>"}',
            });
      await expect(propose).rejects.toThrow('重排中断');
      expect(index.messages()).toEqual(before);
      expect(log.state.messages).toEqual(before);
      expect(index.cardConditions(cardId)).toBeUndefined();
      expect(index.stagedSnapshots(cardId)).toBeUndefined();
      const drafts = kind === '配音' ? 'pending-audio' : 'staged-snapshots';
      expect(readdirSync(join(directory, '.linetest', drafts))).toEqual([]);
    },
    { ttsSynthesizer: async () => tone() },
  );
});

it('没有后续引导时保存普通提案沿用单条写入，不额外开启事务', async () => {
  await withMediaWork(async (host) => {
    const editor = host['current']?.editor;
    if (!editor) throw Error('缺少作品');
    editor.log.startTurn('开始');
    const tx = vi.spyOn(editor.repo.index, 'transaction');
    const move = vi.spyOn(editor.repo.index, 'moveMessagesToEnd');
    const card = editor.propose(EditProposalSchema.parse({ summary: '旁白', commands: [add] }));
    expect(card.status).toBe('pending');
    expect(tx).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });
});
