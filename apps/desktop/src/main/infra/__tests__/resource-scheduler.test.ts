import { getEventListeners } from 'node:events';
import { expect, it, vi } from 'vitest';
import { GlobalResourceScheduler, type ResourcePriority } from '../resource-scheduler.js';

it.each([0, -1, 1.5, NaN, Infinity])('拒绝非法容量 %s', (capacity) => {
  expect(() => new GlobalResourceScheduler({ analysis: capacity })).toThrow(RangeError);
});

it('默认各池并发为 2，满池不影响其他资源，重复释放不多签发', async () => {
  const scheduler = new GlobalResourceScheduler();
  const idle = { capacity: 2, active: 0, queuedForeground: 0, queuedBackground: 0 };
  const before = scheduler.snapshot();
  const one = await scheduler.acquire('ffmpeg', 'background');
  const two = await scheduler.acquire('ffmpeg', 'foreground');
  const third = scheduler.acquire('ffmpeg', 'foreground');
  const other = await scheduler.acquire('offscreen', 'background');
  expect(before).toEqual({ offscreen: idle, ffmpeg: idle, analysis: idle });
  expect(scheduler.snapshot()).toEqual({
    offscreen: { ...idle, active: 1 },
    ffmpeg: { ...idle, active: 2, queuedForeground: 1 },
    analysis: idle,
  });
  one.release();
  one.release();
  expect(scheduler.snapshot().ffmpeg).toEqual({ ...idle, active: 2 });
  (await third).release();
  other.release();
  two.release();
  expect(scheduler.snapshot()).toEqual(before);
});

it('前景优先，同级先进先出，任务完成后自动移交名额', async () => {
  const scheduler = new GlobalResourceScheduler({ offscreen: 1 });
  const holder = await scheduler.acquire('offscreen', 'background');
  const order: string[] = [];
  const enqueue = (priority: ResourcePriority, name: string) =>
    scheduler.run('offscreen', priority, undefined, async () => order.push(name));
  const results = Promise.all([
    enqueue('background', 'B1'),
    enqueue('foreground', 'F1'),
    enqueue('background', 'B2'),
    enqueue('foreground', 'F2'),
  ]);
  expect(scheduler.snapshot().offscreen).toEqual({
    capacity: 1,
    active: 1,
    queuedForeground: 2,
    queuedBackground: 2,
  });
  holder.release();
  expect(await results).toEqual([3, 1, 4, 2]);
  expect(order).toEqual(['F1', 'F2', 'B1', 'B2']);
  expect(scheduler.snapshot().offscreen.active).toBe(0);
});

it('入队前和等待中的中止均原样拒绝，签发后解除监听且不提前归还', async () => {
  const scheduler = new GlobalResourceScheduler({ analysis: 1 });
  const holder = await scheduler.acquire('analysis', 'background');
  const controller = new AbortController();
  const reason = new Error('关闭作品');
  const pending = scheduler.acquire('analysis', 'foreground', controller.signal);
  const next = new AbortController();
  const survivor = scheduler.acquire('analysis', 'background', next.signal);
  controller.abort(reason);
  expect(scheduler.snapshot().analysis.queuedForeground).toBe(0);
  await expect(pending).rejects.toBe(reason);
  holder.release();
  const lease = await survivor;
  expect(getEventListeners(next.signal, 'abort')).toEqual([]);
  next.abort();
  expect(scheduler.snapshot().analysis.active).toBe(1);
  lease.release();
  await expect(scheduler.acquire('analysis', 'foreground', controller.signal)).rejects.toBe(reason);
  expect(scheduler.snapshot().analysis.active).toBe(0);
});

it('同一中止事件先释放旧租约时，跳过已中止但尚未执行取消回调的等待者', async () => {
  const scheduler = new GlobalResourceScheduler({ ffmpeg: 1 });
  const holder = await scheduler.acquire('ffmpeg', 'background');
  const controller = new AbortController();
  controller.signal.addEventListener('abort', holder.release);
  const cancelled = scheduler.acquire('ffmpeg', 'foreground', controller.signal);
  const survivor = scheduler.acquire('ffmpeg', 'background');
  controller.abort();
  await expect(cancelled).rejects.toBe(controller.signal.reason);
  (await survivor).release();
  expect(scheduler.snapshot().ffmpeg.active).toBe(0);
});

it('任务异常和刚签发即取消都能归还名额', async () => {
  const scheduler = new GlobalResourceScheduler({ ffmpeg: 1 });
  const reason = new Error('编码失败');
  await expect(
    scheduler.run('ffmpeg', 'foreground', undefined, async () => {
      throw reason;
    }),
  ).rejects.toBe(reason);
  const controller = new AbortController();
  const task = vi.fn(async () => 1);
  const pending = scheduler.run('ffmpeg', 'background', controller.signal, task);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(task).not.toHaveBeenCalled();
  expect(scheduler.snapshot().ffmpeg.active).toBe(0);
});
