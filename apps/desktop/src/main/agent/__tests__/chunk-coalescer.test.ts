import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StreamChunkCoalescer } from '../session/chunk-coalescer.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('每毫秒一段，持续 480 毫秒固定写出十次，保留全部字符和空白', () => {
  const write = vi.fn();
  const stream = new StreamChunkCoalescer(write, vi.fn());
  const deltas = Array.from({ length: 480 }, (_, i) => ` ${i}字\n`);
  for (const delta of deltas) {
    stream.push('text', delta);
    vi.advanceTimersByTime(1);
  }
  expect(write).toHaveBeenCalledTimes(10);
  expect(write.mock.calls[0]).toEqual(['text', deltas.slice(0, 48).join('')]);
  expect(write.mock.calls.map(([, text]) => text).join('')).toBe(deltas.join(''));
  expect(vi.getTimerCount()).toBe(0);
});

it('思考和正文切换、显式屏障均同步写出，屏障前的计时不影响下一段', () => {
  const write = vi.fn();
  const stream = new StreamChunkCoalescer(write, vi.fn());
  stream.push('thought', '先');
  stream.push('thought', '想');
  vi.advanceTimersByTime(47);
  expect(write).not.toHaveBeenCalled();
  stream.push('text', '再');
  expect(write.mock.calls).toEqual([['thought', '先想']]);
  vi.advanceTimersByTime(1);
  stream.push('text', '写');
  stream.push('thought', '复核');
  expect(write.mock.calls.at(-1)).toEqual(['text', '再写']);
  stream.flush();
  stream.flush();
  expect(write.mock.calls).toEqual([
    ['thought', '先想'],
    ['text', '再写'],
    ['thought', '复核'],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it('释放只交付一次尾段，忽略迟到的增量且不遗留定时器', () => {
  const write = vi.fn();
  const stream = new StreamChunkCoalescer(write, vi.fn());
  stream.push('text', '');
  expect(vi.getTimerCount()).toBe(0);
  stream.push('text', '末尾');
  stream.dispose();
  expect(write).toHaveBeenCalledExactlyOnceWith('text', '末尾');
  stream.dispose();
  stream.push('text', '迟到');
  expect(vi.getTimerCount()).toBe(0);
  vi.runAllTimers();
  expect(write).toHaveBeenCalledOnce();
});

it('定时写入失败交给宿主处理，不抛出未捕获异常或继续写入', () => {
  const fail = vi.fn();
  const stream = new StreamChunkCoalescer(() => {
    throw new Error('磁盘已满');
  }, fail);
  stream.push('text', '回复');
  vi.advanceTimersByTime(48);
  stream.push('text', '后续');
  expect(fail).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
