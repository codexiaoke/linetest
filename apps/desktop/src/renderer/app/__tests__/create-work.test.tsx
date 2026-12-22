import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { PROMPT_TARGET_CHANGED, type DesktopBridgeApi } from '@linetest/contracts';
import { fixture } from '../../shared/testing';
import { DesktopApp } from '../DesktopApp';
import * as router from '../AppRouter';

vi.mock('react', { spy: true });
afterEach(() => vi.restoreAllMocks());

const open = { type: 'open_work', directory: '/synthetic/lesson' } as const;
const create = { type: 'create_work', title: '海边' } as const;
const episode = { type: 'open_course_episode', episodeId: 'intro' } as const;
const reason = '目录缺少作品清单';
const target = { workDirectory: open.directory, workId: 'lesson' };
const opened = { opened: true, target } as const;
const cancelled = { opened: false } as const;
const initialPrompt = '  剪一段海边的落日。\n配上音乐。  ';

function render(unsentPrompt?: string) {
  const snapshot = fixture('empty');
  const dispatch = vi.fn<DesktopBridgeApi['dispatch']>(async () => opened);
  const getSnapshot = vi.fn(async () => snapshot);
  const routes = vi.spyOn(router, 'AppRouter');
  // 静态渲染只接管快照和错误状态，实际请求仍从路由经应用和快照钩子发送。
  let failure = '';
  const recover = vi.fn();
  vi.mocked(React.useState)
    .mockImplementationOnce(() => [snapshot, vi.fn()])
    .mockImplementationOnce(() => [
      failure,
      (next) => {
        if (typeof next !== 'string') throw Error('错误条需要文本');
        failure = next;
      },
    ])
    .mockImplementationOnce(() => [unsentPrompt, recover]);
  const html = renderToStaticMarkup(
    <DesktopApp bridge={{ getSnapshot, dispatch, subscribeSnapshot: vi.fn() }} />,
  );
  const route = routes.mock.lastCall?.[0];
  if (!route) throw Error('缺少应用请求入口');
  return { ...route, dispatch, getSnapshot, html, recover, error: () => failure };
}

it('创建成功才按回执中的作品目录和 ID 发送首句，不等待导演完成才关闭表单', async () => {
  const app = render();
  app.dispatch
    .mockResolvedValueOnce(opened)
    .mockImplementationOnce(() => new Promise<void>(() => {}));
  expect(
    await app.send(create, { initialPrompt, formDetached: new AbortController().signal }),
  ).toBe(true);
  expect(app.dispatch.mock.calls).toEqual([
    [create],
    [{ type: 'send_prompt', text: initialPrompt, expectedWork: target }],
  ]);
  expect(app.recover).not.toHaveBeenCalled();
});

it.each([open, create, episode])(
  '$type 失败后成功打开课节，只清除旧的打开错误',
  async (request) => {
    const app = render();
    app.dispatch.mockRejectedValueOnce(Error(reason));
    expect(await app.send(request)).toBe(false);
    expect(app.error()).toBe(reason);
    expect(await app.send(episode)).toBe(true);
    expect(app.error()).toBe('');
  },
);

it('打开期间发生的同文案其他错误仍保留', async () => {
  const app = render();
  app.dispatch.mockRejectedValueOnce(Error(reason));
  await app.send(open);
  const pending = app.send(create);
  app.report(Error(reason));
  expect(await pending).toBe(true);
  expect(app.error()).toBe(reason);
});

it.each(['report', 'send', 'open', 'cancel'] as const)(
  '较早的打开请求迟到失败，不能盖住更新的 %s 结果',
  async (source) => {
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
    const newer = '录制失败';
    if (source === 'report') app.report(Error(newer));
    if (source === 'send') {
      app.dispatch.mockRejectedValueOnce(Error(newer));
      expect(await app.send({ type: 'undo' })).toBe(false);
    }
    if (source === 'open') expect(await app.send(create)).toBe(true);
    if (source === 'cancel') {
      app.dispatch.mockResolvedValueOnce(cancelled);
      expect(await app.send(episode)).toBe(false);
    }
    fail(Error(reason));
    expect(await pending).toBe(false);
    expect(app.error()).toBe(source === 'report' || source === 'send' ? newer : '');
  },
);

it.each([
  { type: 'open_work' } as const,
  create,
  episode,
  { type: 'create_course', title: '课程' } as const,
])('取消 $type 保留原错误', async (request) => {
  const app = render();
  app.dispatch.mockRejectedValueOnce(Error(reason)).mockResolvedValueOnce(cancelled);
  await app.send(open);
  expect(await app.send(request)).toBe(false);
  expect(app.error()).toBe(reason);
});

it('课程打开失败后，成功打开作品也清除旧提示；取消选择课程则保留', async () => {
  const app = render();
  app.dispatch.mockRejectedValueOnce(Error(reason)).mockResolvedValueOnce(cancelled);
  expect(await app.send({ type: 'open_course', directory: '/synthetic/course' })).toBe(false);
  expect(app.error()).toBe(reason);
  expect(await app.send({ type: 'open_course' })).toBe(false);
  expect(app.error()).toBe(reason);
  expect(await app.send(open)).toBe(true);
  expect(app.error()).toBe('');
});

it('取消时先保留表单，稍后因切换作品卸载才恢复首句，不改变原错误', async () => {
  const app = render();
  const form = new AbortController();
  app.report(reason);
  app.dispatch.mockResolvedValueOnce(cancelled);
  expect(await app.send(create, { initialPrompt, formDetached: form.signal })).toBe(false);
  expect(app.recover).not.toHaveBeenCalled();
  form.abort();
  expect(app.recover).toHaveBeenCalledExactlyOnceWith(initialPrompt);
  expect(app.error()).toBe(reason);
  expect(app.dispatch).toHaveBeenCalledExactlyOnceWith(create);
});

it('工作台显示可复制的未发原文，不自动填入当前作品的对话', () => {
  const { html } = render(initialPrompt);
  expect(html).toContain('创作要求未能发送');
  expect(html).toMatch(/<textarea[^>]*readOnly/i);
  expect(html).toContain(initialPrompt);
});

it('耗时操作失败前又打开了别的作品，失败原因仍要显示', async () => {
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
  const pending = app.send({ type: 'undo' });
  expect(await app.send(open)).toBe(true);
  fail(Error('导出失败'));
  expect(await pending).toBe(false);
  expect(app.error()).toBe('导出失败');
});

it.each([
  ['作品已切换', 'empty', false, true],
  ['握手失败，对话还是空的', 'base', false, true],
  ['制作中途失败，原文已在对话里', 'base', true, false],
  ['制作中途失败后切走', 'empty', true, false],
] as const)('首句发送失败：%s', async (cause, view, recorded, recover) => {
  const app = render();
  const base = fixture(view);
  const message = { id: 'm', role: 'user' as const, items: [] };
  app.getSnapshot.mockResolvedValue({
    ...base,
    session: { ...base.session, messages: recorded ? [message] : [] },
  });
  const shown = base.view.status === 'empty' ? undefined : base.view.workDirectory;
  const workDirectory = shown ?? '/synthetic/new';
  const failure = cause === '作品已切换' ? PROMPT_TARGET_CHANGED : '导演连接失败';
  app.dispatch
    .mockResolvedValueOnce({ opened: true, target: { workDirectory, workId: 'new' } })
    .mockRejectedValueOnce(Error(failure));
  const formDetached = new AbortController().signal;
  expect(await app.send(create, { initialPrompt, formDetached })).toBe(true);
  await vi.waitFor(() =>
    expect(app.getSnapshot.mock.calls.length + app.recover.mock.calls.length).toBeGreaterThan(0),
  );
  await Promise.resolve();
  expect(app.error()).toBe(failure);
  expect(app.recover.mock.calls).toEqual(recover ? [[initialPrompt]] : []);
});
