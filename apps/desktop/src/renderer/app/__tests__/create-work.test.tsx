import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopBridgeApi } from '@linetest/contracts';
import { fixture } from '../../shared/testing';
import { DesktopApp } from '../DesktopApp';
import * as router from '../AppRouter';

vi.mock('react', { spy: true });
afterEach(() => vi.restoreAllMocks());

function render(before: 'empty' | 'base' = 'empty', after: 'empty' | 'base' = 'base') {
  const dispatch = vi.fn<DesktopBridgeApi['dispatch']>().mockResolvedValue(undefined);
  const routes = vi.spyOn(router, 'AppRouter');
  // 静态渲染只接管快照和错误状态，实际请求仍从路由经应用和快照钩子发送。
  let failure = '';
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [fixture(before), vi.fn()])
    .mockImplementationOnce(() => [
      failure,
      (next) => {
        if (typeof next !== 'string') throw Error('错误条需要文本');
        failure = next;
      },
    ]);
  renderToStaticMarkup(
    <DesktopApp
      bridge={{ getSnapshot: async () => fixture(after), dispatch, subscribeSnapshot: vi.fn() }}
    />,
  );
  const route = routes.mock.lastCall?.[0];
  if (!route) throw Error('缺少应用请求入口');
  return { ...route, dispatch, error: () => failure };
}

it.each([
  ['empty', 'empty', false],
  ['base', 'base', false],
  ['empty', 'base', true],
] as const)('系统选目录后从 %s 到 %s，只有新作品才允许发送首句', async (before, after, created) => {
  const { send } = render(before, after);
  expect(await send({ type: 'create_work', title: '海边' })).toBe(created);
});

const open = { type: 'open_work', directory: '/synthetic/lesson' } as const;
const create = { type: 'create_work', title: '海边' } as const;
const reason = '目录缺少作品清单';

it.each([open, create])('$type 失败后成功打开作品，只清除旧的作品错误', async (request) => {
  const app = render();
  app.dispatch.mockRejectedValueOnce(Error(reason));
  expect(await app.send(request)).toBe(false);
  expect(app.error()).toBe(reason);
  expect(await app.send(open)).toBe(true);
  expect(app.error()).toBe('');
});

it('打开期间发生的同文案其他错误仍保留', async () => {
  const app = render();
  app.dispatch.mockRejectedValueOnce(Error(reason));
  await app.send(open);
  const pending = app.send(create);
  app.report(Error(reason));
  expect(await pending).toBe(true);
  expect(app.error()).toBe(reason);
});

it('较早的打开请求迟到失败，不能盖住新建成功的结果', async () => {
  const app = render();
  let fail: (error: Error) => void = () => {
    throw Error('请求尚未发出');
  };
  app.dispatch.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  const pending = app.send(open);
  expect(await app.send(create)).toBe(true);
  fail(Error(reason));
  expect(await pending).toBe(false);
  expect(app.error()).toBe('');
});

it.each([{ type: 'open_work' } as const, create])(
  '取消 $type 选择目录保留原错误',
  async (request) => {
    const app = render('base', 'base');
    app.dispatch.mockRejectedValueOnce(Error(reason));
    await app.send(open);
    expect(await app.send(request)).toBe(false);
    expect(app.error()).toBe(reason);
  },
);

it('课程打开失败后，成功打开作品也清除旧提示；取消选择课程则保留', async () => {
  const app = render();
  app.dispatch.mockRejectedValueOnce(Error(reason));
  expect(await app.send({ type: 'open_course', directory: '/synthetic/course' })).toBe(false);
  expect(app.error()).toBe(reason);
  expect(await app.send({ type: 'open_course' })).toBe(false);
  expect(app.error()).toBe(reason);
  expect(await app.send(open)).toBe(true);
  expect(app.error()).toBe('');
});
