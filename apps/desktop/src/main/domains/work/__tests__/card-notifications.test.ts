import { expect, it, vi } from 'vitest';
import {
  EditProposalSchema,
  type ModificationCard,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import { sessionCards } from '../index.js';
import { add, change, independent, wholePlanHarness } from './whole-plan-helpers.js';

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
