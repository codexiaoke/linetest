import { expect, it, vi } from 'vitest';
import { PowerSaveCoordinator } from '../power-save.js';

it('同一令牌去重，最后一个任务退出才停止阻断，零号句柄也有效', () => {
  const adapter = { start: vi.fn(() => 0), stop: vi.fn() };
  const power = new PowerSaveCoordinator(adapter);
  expect(power.isBlocking).toBe(false);
  const a = power.acquire('A');
  const again = power.acquire('A');
  power.acquire('B');
  expect(adapter.start).toHaveBeenCalledOnce();
  expect(power.activeCount).toBe(2);
  a();
  a();
  again();
  expect(power.activeCount).toBe(1);
  expect(power.isBlocking).toBe(true);
  expect(adapter.stop).not.toHaveBeenCalled();
  power.release('B');
  power.release('B');
  expect(adapter.stop).toHaveBeenCalledExactlyOnceWith(0);
  expect(power.activeCount).toBe(0);
  expect(power.isBlocking).toBe(false);
});

it('退出立即释放全部任务，过期回调不影响复用同一令牌的新任务', () => {
  const adapter = {
    start: vi.fn(() => 12).mockReturnValueOnce(11),
    stop: vi.fn(),
    isStarted: vi.fn((id: number) => id === 12),
  };
  const power = new PowerSaveCoordinator(adapter);
  const stale = power.acquire('A');
  power.acquire('B');
  expect(power.isBlocking).toBe(false);
  power.dispose();
  power.dispose();
  expect(power.activeCount).toBe(0);
  expect(adapter.stop).toHaveBeenCalledExactlyOnceWith(11);
  const fresh = power.acquire('A');
  stale();
  expect(power.isBlocking).toBe(true);
  expect(power.activeCount).toBe(1);
  fresh();
  expect(adapter.stop.mock.calls).toEqual([[11], [12]]);
});

it('启动失败不残留令牌，后续请求仍可重试', () => {
  const start = vi
    .fn(() => 7)
    .mockImplementationOnce(() => {
      throw new Error('启动失败');
    });
  const power = new PowerSaveCoordinator({ start, stop: vi.fn() });
  expect(() => power.acquire('A')).toThrow('启动失败');
  expect(power.activeCount).toBe(0);
  power.acquire('A')();
  expect(start).toHaveBeenCalledTimes(2);
});

it('默认构造及空闲释放无需启动 Electron', () => {
  const power = new PowerSaveCoordinator();
  expect(power.isBlocking).toBe(false);
  power.dispose();
});
