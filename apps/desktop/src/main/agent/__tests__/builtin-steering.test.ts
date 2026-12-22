import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { TestWorker, pendingTurn, setup, usage } from './director-worker-fixture.js';

function gate() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function withDirector(run: (host: WorkbenchHostController, worker: TestWorker) => Promise<void>) {
  let worker: TestWorker;
  return withMediaWork(
    async (host) => {
      const work = await setup(host);
      await work.acp.warmup();
      await run(host, worker);
    },
    { createBuiltinWorker: (onState) => (worker = new TestWorker(onState)) },
  );
}

function delayReceipt(worker: TestWorker, reject = false) {
  const receipt = gate();
  worker.steerTurn.mockImplementationOnce(async () => {
    await receipt.wait;
    if (reject) throw Error('未接收');
    return { type: 'ack', id: 1 };
  });
  return receipt.release;
}

it.each(['甲', '乙'])('终态剩余甲，排队的%s迟到拒收，两条输入各执行一次', async (second) => {
  await withDirector(async (host, worker) => {
    const session = () => host.getSnapshot().session;
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    const turn = await pendingTurn(worker, 0, '开始');
    await host.dispatch({ type: 'steer_prompt', text: '甲' });
    const first = session().messages.at(-1);
    await host.dispatch({ type: 'queue_prompt', text: second });
    const release = delayReceipt(worker, true);
    const refused = expect(
      host.dispatch({
        type: 'steer_queued_prompt',
        id: session().queuedPrompts?.[0]?.id,
      }),
    ).rejects.toThrow('未接收');
    await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledTimes(2));
    worker.finish(turn, 'stop', ['甲']);
    await setImmediate();
    release();
    await Promise.all([done, refused]);
    const next = await pendingTurn(worker, 1, '甲');
    expect(session().messages.at(-1)).toMatchObject({ id: first?.id, turnId: next.turnId });
    worker.finish(next);
    worker.finish(await pendingTurn(worker, 2, second));
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(worker.requests).toHaveLength(3);
    expect(session().messages).toHaveLength(3);
    expect(session().queuedPrompts).toEqual([]);
  });
});

it.each([false, true])('终态先于确认，同文引导只顺延第二条原消息，准备中=%s', async (buffered) => {
  await withDirector(async (host, worker) => {
    const session = () => host.getSnapshot().session;
    const start = gate();
    const begin = worker.startTurn.bind(worker);
    if (buffered)
      vi.spyOn(worker, 'startTurn').mockImplementationOnce(async (input) => {
        await start.wait;
        return begin(input);
      });
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    await vi.waitFor(() => expect(session().messages).toHaveLength(1));
    const release = delayReceipt(worker);
    const steer = () => host.dispatch({ type: 'steer_prompt', text: '同文' });
    const first = steer();
    const second = steer();
    if (buffered) await Promise.all([first, second]);
    start.release();
    const turn = await pendingTurn(worker, 0, '开始');
    await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledTimes(2));
    worker.finish(turn, 'stop', ['同文']);
    await setImmediate();
    release();
    await Promise.all([first, second, done]);
    const next = await pendingTurn(worker, 1, '同文');
    worker.finish(next);
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(worker.requests).toHaveLength(2);
    const users = session().messages.filter((m) => m.role === 'user');
    expect(users).toHaveLength(3);
    expect(users[1]?.turnId).toBeUndefined();
    expect(users[2]?.turnId).toBe(next.turnId);
  });
});

it.each([false, true])(
  '消费先于确认且进程退出无终态，只保留未消费项，准备中=%s',
  async (buffered) => {
    await withDirector(async (host, worker) => {
      const session = () => host.getSnapshot().session;
      const start = gate();
      const exit = gate();
      vi.spyOn(worker, 'startTurn').mockImplementationOnce(async (input) => {
        worker.requests.push(input);
        await start.wait;
        worker.emit({ type: 'turn_started', turnId: input.turnId });
        await exit.wait;
        worker.state('failed');
        throw Error('进程退出');
      });
      if (!buffered) start.release();
      const done = expect(host.dispatch({ type: 'send_prompt', text: '开始' })).rejects.toThrow(
        '进程退出',
      );
      const turn = await pendingTurn(worker, 0, '开始');
      const release = delayReceipt(worker);
      const first = host.dispatch({ type: 'steer_prompt', text: '已消费' });
      if (buffered) await first;
      start.release();
      await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledOnce());
      worker.emit({ type: 'steer_drained', turnId: turn.turnId, count: 1 });
      release();
      await first;
      await host.dispatch({ type: 'steer_prompt', text: '待发送' });
      exit.release();
      await done;
      expect(session()).toMatchObject({
        queuePaused: true,
        queuedPrompts: [{ text: '待发送' }],
        queuedSteerCount: 0,
      });
    });
  },
);

it('再次引导被拒时恢复原队列和顺序，送达时复用 ID、在旧段之后分段，重开仍一致', async () => {
  await withDirector(async (host, worker) => {
    const session = () => host.getSnapshot().session;
    const directory = host['current']?.workDirectory;
    assert(directory);
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    const turn = await pendingTurn(worker, 0, '开始');
    for (const text of ['甲', '乙', '丙']) await host.dispatch({ type: 'steer_prompt', text });
    const [a, b, c] = session().messages.slice(-3);
    assert(a && b && c);
    worker.finish(turn, 'stop', ['甲', '乙', '丙']);
    await done;
    const { turnId } = await pendingTurn(worker, 1, '甲');
    const text = (delta: string) =>
      worker.emit({ type: 'stream_event', turnId, event: 'text', delta });
    text('前');
    await vi.waitFor(() => expect(session().messages.at(-3)?.role).toBe('agent'));
    const before = session();
    const promote = () =>
      host.dispatch({ type: 'steer_queued_prompt', id: before.queuedPrompts?.[1]?.id });
    worker.steerTurn.mockRejectedValueOnce(Error('未接收'));
    await expect(promote()).rejects.toThrow('未接收');
    expect(session().queuedPrompts).toEqual(before.queuedPrompts);
    expect(session().messages).toEqual(before.messages);
    await promote();
    text('半句');
    worker.emit({ type: 'steer_drained', turnId, count: 1 });
    text('收到');
    worker.finish(await pendingTurn(worker, 1, '甲'));
    worker.finish(await pendingTurn(worker, 2, '乙'));
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    const history = session().messages;
    expect(history.slice(1)).toMatchObject([
      { id: a.id, turnId },
      { items: [{ text: '前半句' }] },
      { id: c.id, items: c.items },
      { items: [{ text: '收到' }], turnId },
      { id: b.id, turnId: worker.requests[2]?.turnId },
    ]);
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory });
    expect(session().messages).toEqual(history);
  });
});

it('多条再次引导同时被拒，保留原队列顺序与消息 ID', async () => {
  await withDirector(async (host, worker) => {
    const session = () => host.getSnapshot().session;
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    const first = await pendingTurn(worker, 0, '开始');
    const texts = ['甲', '乙', '丙'];
    for (const text of texts) await host.dispatch({ type: 'steer_prompt', text });
    worker.finish(first, 'stop', texts);
    await done;
    const next = await pendingTurn(worker, 1, '甲');
    const queued = session().queuedPrompts;
    const ids = session().messages.map((m) => m.id);
    assert(queued && queued.length === 2);
    const release = delayReceipt(worker, true);
    worker.steerTurn.mockRejectedValueOnce(new Error('未接收'));
    const attempts = queued.map(({ id }) =>
      expect(host.dispatch({ type: 'steer_queued_prompt', id })).rejects.toThrow('未接收'),
    );
    await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledTimes(5));
    release();
    await Promise.all(attempts);
    expect(session().queuedPrompts).toEqual(queued);
    worker.finish(next);
    for (const [i, text] of texts.slice(1).entries())
      worker.finish(await pendingTurn(worker, i + 2, text));
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(session().messages.map((m) => m.id)).toEqual(ids);
  });
});

it('先有消费与正文、再有确认，回合不能将回应并入插话前的句子', async () => {
  await withDirector(async (host, worker) => {
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    const turn = await pendingTurn(worker, 0, '开始');
    const { turnId } = turn;
    const text = (delta: string) =>
      worker.emit({ type: 'stream_event', turnId, event: 'text', delta });
    text('前文');
    const release = delayReceipt(worker);
    const steering = host.dispatch({ type: 'steer_prompt', text: '换个颜色' });
    await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledOnce());
    worker.emit({ type: 'steer_drained', turnId, count: 1 });
    text('改好了');
    worker.finish(turn);
    await setImmediate();
    release();
    await Promise.all([steering, done]);
    expect(host.getSnapshot().session.messages.slice(1)).toMatchObject([
      { role: 'agent', items: [{ text: '前文' }] },
      { role: 'user', items: [{ text: '换个颜色' }] },
      { role: 'agent', items: [{ text: '改好了' }], status: 'completed' },
    ]);
    expect(worker.requests).toHaveLength(1);
  });
});

it('甲已确认后消费，后续乙等待确认时不阻塞甲的送达和回复', async () => {
  await withDirector(async (host, worker) => {
    const session = () => host.getSnapshot().session;
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    const turn = await pendingTurn(worker, 0, '开始');
    const { turnId } = turn;
    await host.dispatch({ type: 'steer_prompt', text: '甲' });
    const release = delayReceipt(worker);
    const b = host.dispatch({ type: 'steer_prompt', text: '乙' });
    await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledTimes(2));
    worker.emit({ type: 'steer_drained', turnId, count: 1 });
    worker.emit({ type: 'stream_event', turnId, event: 'text', delta: '回应甲' });
    worker.emit({ type: 'usage_update', turnId, usage });
    const before = session().messages.at(-1);
    release();
    await b;
    worker.finish(turn, 'stop', ['乙']);
    await done;
    worker.finish(await pendingTurn(worker, 1, '乙'));
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(before).toMatchObject({ role: 'agent', items: [{ text: '回应甲' }] });
  });
});

it('终态后唯一在途项被拒收，沿原队列继续发送一次', async () => {
  await withDirector(async (host, worker) => {
    const session = () => host.getSnapshot().session;
    const done = host.dispatch({ type: 'send_prompt', text: '开始' });
    const turn = await pendingTurn(worker, 0, '开始');
    await host.dispatch({ type: 'queue_prompt', text: '待发' });
    const release = delayReceipt(worker, true);
    const refused = expect(
      host.dispatch({ type: 'steer_queued_prompt', id: session().queuedPrompts?.[0]?.id }),
    ).rejects.toThrow('未接收');
    await vi.waitFor(() => expect(worker.steerTurn).toHaveBeenCalledOnce());
    worker.finish(turn);
    await setImmediate();
    release();
    await Promise.all([refused, done]);
    worker.finish(await pendingTurn(worker, 1, '待发'));
    await vi.waitFor(() => expect(session().prompting).toBe(false));
    expect(worker.requests).toHaveLength(2);
    expect(session().queuedPrompts).toEqual([]);
  });
});
