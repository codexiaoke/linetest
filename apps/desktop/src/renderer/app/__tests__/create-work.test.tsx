import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import * as state from '../../shared/state';
import { fixture } from '../../shared/testing';
import { DesktopApp } from '../DesktopApp';
import * as router from '../AppRouter';

afterEach(() => vi.restoreAllMocks());

it.each([
  ['empty', 'empty', false],
  ['base', 'base', false],
  ['empty', 'base', true],
] as const)('系统选目录后从 %s 到 %s，只有新作品才允许发送首句', async (before, after, created) => {
  vi.spyOn(state, 'useWorkSnapshot').mockReturnValue({
    snapshot: fixture(before),
    send: async () => true,
    report: vi.fn(),
    error: '',
    setError: vi.fn(),
  });
  const routes = vi.spyOn(router, 'AppRouter');
  renderToStaticMarkup(
    <DesktopApp
      bridge={{
        getSnapshot: async () => fixture(after),
        dispatch: vi.fn(),
        subscribeSnapshot: vi.fn(),
      }}
    />,
  );
  const send = routes.mock.lastCall?.[0].send;
  if (!send) throw Error('缺少应用请求入口');
  expect(await send({ type: 'create_work', title: '海边' })).toBe(created);
});
