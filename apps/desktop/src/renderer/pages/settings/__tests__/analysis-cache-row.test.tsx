import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { installReactDomShim, restoreReactDomShim } from '../../../shared/testing/mini-dom';
import { AnalysisCacheRow } from '../sections/AnalysisCacheRow';

it('设置首屏不触发扫描，快速离开可撤销任务，重新打开后在空闲时核对磁盘', async () => {
  const { container } = installReactDomShim();
  const root = createRoot(container);
  const tasks = new Map<number, () => void>();
  let id = 0;
  const send = vi.fn(async () => true);
  Object.assign(window, {
    requestIdleCallback(task: () => void) {
      tasks.set(++id, task);
      return id;
    },
    cancelIdleCallback(key: number) {
      tasks.delete(key);
    },
  });
  const render = () => act(() => root.render(<AnalysisCacheRow bytes={100} send={send} />));
  try {
    await render();
    expect(send).not.toHaveBeenCalled();
    expect(tasks.size).toBe(1);
    await act(() => root.render(null));
    expect(tasks.size).toBe(0);
    await render();
    await act(async () => tasks.get(id)?.());
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'refresh_analysis_cache' });
  } finally {
    await act(() => root.unmount());
    restoreReactDomShim();
  }
});
