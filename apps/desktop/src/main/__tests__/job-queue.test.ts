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
    queue.close();
  } finally {
    vi.useRealTimers();
  }
});
