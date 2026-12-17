import { expect, it, vi } from 'vitest';
import type { JobRecord } from '@linetest/contracts';
import { JobQueue } from '../job-queue.js';

it('并发限额、进度与取消信号传播，取消后的迟到结果保持终态', async () => {
  const q = new JobQueue(1),
    states: JobRecord[] = [];
  q.subscribe((job) => states.push(job));
  let release = () => {};
  let aborted = false;
  const first = q.enqueue({ title: '抽帧', kind: 'inspect_frames' }, async (signal, progress) => {
    progress(0.5);
    signal.addEventListener('abort', () => {
      aborted = true;
    });
    await new Promise<void>((r) => {
      release = r;
    });
    progress(1);
  });
  let runs = 0;
  const next = q.enqueue(
    { title: '导出', kind: 'export' },
    async () => {
      runs++;
      return 'test.mp4';
    },
    (path) => path,
  );
  expect(states.at(-1)?.state.status).toBe('queued');
  q.cancel(first.id);
  await expect(first.result).rejects.toThrow();
  expect(aborted).toBe(true);
  expect(runs).toBe(0);
  release();
  await next.result;
  expect(states.filter((r) => r.id === first.id).map((r) => r.state.status)).toEqual([
    'queued',
    'running',
    'running',
    'cancelled',
  ]);
  expect(states.at(-1)?.state).toEqual({ status: 'completed', outputPath: 'test.mp4' });
  q.close();
});
it('超时会终止任务，排队任务收到关闭后立即收敛', async () => {
  vi.useFakeTimers();
  try {
    const queue = new JobQueue(1, 50),
      seen: JobRecord[] = [];
    queue.subscribe((j) => seen.push(j));
    const slow = queue.enqueue({ title: '超时', kind: 'ingest' }, async (signal) => {
      await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
    });
    const waiting = queue.enqueue({ title: '等待', kind: 'prepare' }, async () => {});
    queue.cancel(waiting.id);
    await vi.advanceTimersByTimeAsync(51);
    await expect(slow.result).rejects.toThrow('超时');
    await expect(waiting.result).rejects.toThrow('取消');
    expect(seen.findLast((j) => j.id === slow.id)?.state.status).toBe('failed');
    expect(seen.findLast((j) => j.id === waiting.id)?.state.status).toBe('cancelled');
    queue.close();
  } finally {
    vi.useRealTimers();
  }
});

it('stall 模式下持续推进进度可超过总时长而不失败，停止推进后按看门狗超时', async () => {
  vi.useFakeTimers();
  try {
    const queue = new JobQueue(1, 120_000);
    const seen: JobRecord[] = [];
    queue.subscribe((j) => seen.push(j));

    // 模拟 5 分钟导出：每 30 秒推进一次进度，总时长 300 秒远超 120 秒仍成功。
    const longExport = queue.enqueue(
      { title: '长片导出', kind: 'export' },
      async (signal, progress) => {
        for (let step = 1; step <= 10; step++) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 30_000);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                reject(signal.reason);
              },
              { once: true },
            );
          });
          progress(step / 10);
        }
        return '/exports/long.mp4';
      },
      (path) => path,
      { timeout: { kind: 'stall', ms: 120_000 } },
    );

    await vi.advanceTimersByTimeAsync(300_000);
    await expect(longExport.result).resolves.toBe('/exports/long.mp4');
    expect(seen.findLast((j) => j.id === longExport.id)?.state).toEqual({
      status: 'completed',
      outputPath: '/exports/long.mp4',
    });

    // 停止推进 120 秒后失败，失败信息写明「导出 120 秒无进展」。
    let stalledAborted = false;
    const stalled = queue.enqueue(
      { title: '卡死导出', kind: 'export' },
      async (signal, progress) => {
        progress(0.2);
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              stalledAborted = true;
              resolve();
            },
            { once: true },
          );
        });
      },
      { timeout: { kind: 'stall', ms: 120_000 } },
    );
    const stalledRejection = expect(stalled.result).rejects.toThrow('导出 120 秒无进展');
    await vi.advanceTimersByTimeAsync(119_999);
    expect(stalledAborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stalledRejection;
    expect(stalledAborted).toBe(true);
    expect(seen.findLast((j) => j.id === stalled.id)?.state).toEqual({
      status: 'failed',
      message: '导出 120 秒无进展',
    });
    queue.close();
  } finally {
    vi.useRealTimers();
  }
});

it('stall 模式下 heartbeat 可重置看门狗计时且不重复推送进度事件', async () => {
  vi.useFakeTimers();
  try {
    const queue = new JobQueue(1, 120_000);
    const seen: JobRecord[] = [];
    queue.subscribe((j) => seen.push(j));

    const finalizing = queue.enqueue(
      { title: '收尾封装', kind: 'export' },
      async (signal, progress, heartbeat) => {
        progress(1);
        // 连续 240 秒无新进度，仅每 20 秒心跳一次，仍应成功完成。
        for (let i = 0; i < 12; i++) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 20_000);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                reject(signal.reason);
              },
              { once: true },
            );
          });
          heartbeat();
        }
        return '/exports/finalized.mp4';
      },
      (path) => path,
      { timeout: { kind: 'stall', ms: 120_000 } },
    );

    await vi.advanceTimersByTimeAsync(240_000);
    await expect(finalizing.result).resolves.toBe('/exports/finalized.mp4');
    const runningUpdates = seen.filter(
      (j) => j.id === finalizing.id && j.state.status === 'running',
    );
    // 只有进入 running(0) 与 progress(1) 两次通知，12 次 heartbeat 不刷屏。
    expect(runningUpdates).toHaveLength(2);
    queue.close();
  } finally {
    vi.useRealTimers();
  }
});

it('total 模式即使持续推进进度和心跳也会在总时长上限失败，且与主动取消状态区分正确', async () => {
  vi.useFakeTimers();
  try {
    const queue = new JobQueue(2, 120_000);
    const seen: JobRecord[] = [];
    queue.subscribe((j) => seen.push(j));

    const totalCapped = queue.enqueue(
      { title: '有上限任务', kind: 'inspect_frames' },
      async (signal, progress, heartbeat) => {
        const ticker = setInterval(() => {
          progress(0.5);
          heartbeat();
        }, 10_000);
        try {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        } finally {
          clearInterval(ticker);
        }
      },
      { timeout: { kind: 'total', ms: 50_000 } },
    );

    const manuallyCancelled = queue.enqueue(
      { title: '主动取消任务', kind: 'export' },
      async (signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
      { timeout: { kind: 'stall', ms: 50_000 } },
    );

    const totalRejection = expect(totalCapped.result).rejects.toMatchObject({
      name: 'TimeoutError',
      message: '后台任务超时',
    });
    const cancelRejection = expect(manuallyCancelled.result).rejects.toThrow('任务已取消');

    await vi.advanceTimersByTimeAsync(20_000);
    queue.cancel(manuallyCancelled.id);
    await cancelRejection;
    // 取消后时间继续推进超过原看门狗窗口，终态仍保持 cancelled 不被覆盖为 failed。
    await vi.advanceTimersByTimeAsync(35_000);
    await totalRejection;

    expect(seen.findLast((j) => j.id === totalCapped.id)?.state).toEqual({
      status: 'failed',
      message: '后台任务超时',
    });
    expect(seen.findLast((j) => j.id === manuallyCancelled.id)?.state).toEqual({
      status: 'cancelled',
    });
    queue.close();
  } finally {
    vi.useRealTimers();
  }
});

it('千次逐帧进度只按累计百分比发布，首尾及终态立即送达', async () => {
  vi.useFakeTimers();
  const queue = new JobQueue();
  try {
    const states: JobRecord['state'][] = [];
    queue.subscribe(({ state }) => states.push(state));
    const task = queue.enqueue({ kind: 'export', title: '逐帧' }, async (_, progress) => {
      for (let i = 1; i <= 1000; i++) progress(i / 1000);
    });
    expect(states.slice(0, 3)).toEqual([
      { status: 'queued' },
      { status: 'running', progress: 0 },
      { status: 'running', progress: 0.01 },
    ]);
    expect(states.at(-1)).toEqual({ status: 'running', progress: 1 });
    expect(states).toHaveLength(102);
    await task.result;
    expect(states.at(-1)).toEqual({ status: 'completed' });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    queue.close();
    vi.useRealTimers();
  }
});

it('被合并的进度也重置停滞看门狗，满 80 毫秒、回到零和取消立即发布', async () => {
  vi.useFakeTimers();
  const queue = new JobQueue();
  try {
    const states: JobRecord['state'][] = [];
    queue.subscribe(({ state }) => states.push(state));
    const task = queue.enqueue(
      { kind: 'export', title: '慢速导出' },
      async (signal, progress) => {
        for (let i = 1; i <= 4; i++) {
          await new Promise<void>((resolve) => setTimeout(resolve, 20));
          progress(i / 1000);
        }
        progress(0);
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      },
      { timeout: { kind: 'stall', ms: 30 } },
    );
    await vi.advanceTimersByTimeAsync(79);
    expect(states).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(states.slice(-2)).toEqual([
      { status: 'running', progress: 0.004 },
      { status: 'running', progress: 0 },
    ]);
    queue.cancel(task.id);
    expect(states.at(-1)).toEqual({ status: 'cancelled' });
    await expect(task.result).rejects.toThrow('取消');
  } finally {
    queue.close();
    vi.useRealTimers();
  }
});
