import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopBridgeApi, WorkbenchSnapshot } from '@linetest/contracts';
import { useWorkSnapshot } from '../../../renderer/shared/state/useWorkSnapshot.js';
import { withMediaWork } from '../../__tests__/fixtures/media-fixtures.js';

vi.mock('react', { spy: true });
afterEach(() => vi.restoreAllMocks());

const create = { type: 'create_work', title: '作品 C' } as const;
const initialPrompt = '  剪一段海边的落日。  ';

// 让真实钩子在作品 A 的快照下发出请求，模拟预加载合帧、尚未交付下一份推送的窗口。
function render(bridge: DesktopBridgeApi, snapshot: WorkbenchSnapshot) {
  const dispatch = vi.fn(bridge.dispatch);
  const getSnapshot = vi.fn(bridge.getSnapshot);
  const recover = vi.fn();
  const showError = vi.fn();
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [snapshot, vi.fn()])
    .mockImplementationOnce(() => ['', showError])
    .mockImplementationOnce(() => [undefined, recover]);
  let send: ReturnType<typeof useWorkSnapshot>['send'] | undefined;
  function Probe() {
    send = useWorkSnapshot({ ...bridge, dispatch, getSnapshot }).send;
    return null;
  }
  renderToStaticMarkup(React.createElement(Probe));
  if (!send) throw Error('缺少工作台入口');
  return { send, dispatch, getSnapshot, recover, showError };
}

it('从 A 打开 B 并同时取消新建 C，不把 B 的打开结果当作 C 的成功', async () => {
  const form = new AbortController();
  const chooseDirectory = vi.fn(async () => {
    // 选择目录期间，先前打开 B 的推送已使 A 的新建表单卸载。
    form.abort();
    return undefined;
  });
  await withMediaWork(
    async (host, directory, root) => {
      const other = join(root, 'B');
      await host.dispatch({ type: 'create_work', title: '作品 B', directory: other });
      await host.dispatch({ type: 'open_work', directory });
      const app = render(
        {
          getSnapshot: async () => host.getSnapshot(),
          dispatch: (req) => host.dispatch(req),
          subscribeSnapshot: (push) => host.subscribe(push),
        },
        host.getSnapshot(),
      );
      const opening = app.send({ type: 'open_work', directory: other });
      const creating = app.send(create, { initialPrompt, formDetached: form.signal });
      expect(await opening).toBe(true);
      expect(await creating).toBe(false);
      expect(app.recover).toHaveBeenCalledWith(initialPrompt);
      expect(chooseDirectory).toHaveBeenCalledExactlyOnceWith('create_work');
      expect(host.getSnapshot().view).toMatchObject({ workDirectory: other });
      expect(app.dispatch.mock.calls.map(([req]) => req.type)).toEqual([
        'open_work',
        'create_work',
      ]);
      expect(app.getSnapshot).not.toHaveBeenCalled();
    },
    { chooseDirectory },
  );
});

it('新建完成后首句绑定实际落盘作品，已切到别处时不交给导演且保留原文', async () => {
  await withMediaWork(async (host, directory, root) => {
    const created = join(root, 'C');
    const prompt = vi.fn();
    const app = render(
      {
        getSnapshot: async () => host.getSnapshot(),
        subscribeSnapshot: (push) => host.subscribe(push),
        async dispatch(req) {
          const result = await host.dispatch(req);
          if (req.type === 'create_work') {
            await host.dispatch({ type: 'open_work', directory });
            const current = host['current'];
            if (!current) throw Error('缺少切回的作品');
            vi.spyOn(current.acp, 'prompt').mockImplementation(prompt);
          }
          return result;
        },
      },
      host.getSnapshot(),
    );
    expect(
      await app.send(
        { ...create, directory: created },
        { initialPrompt, formDetached: new AbortController().signal },
      ),
    ).toBe(true);
    await vi.waitFor(() => expect(app.recover).toHaveBeenCalledWith(initialPrompt));
    expect(app.showError).toHaveBeenCalledWith(expect.stringContaining('作品已切换'));
    expect(prompt).not.toHaveBeenCalled();
  });
});
