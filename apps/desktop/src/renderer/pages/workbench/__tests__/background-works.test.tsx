import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import * as popup from '../../../shared/ui/usePopup';
import { TopToolbar } from '../TopToolbar';
import css from '../TopToolbar.module.css#source?raw';

afterEach(() => vi.restoreAllMocks());
const work = {
  workId: 'other',
  workDirectory: '/synthetic/other',
  status: 'running' as const,
  title: '镜头练习',
  stageLabel: '合成中',
  pendingCardCount: 2,
  exportProgress: 0.42,
  updatedAt: '2026-12-15T02:00:00Z',
};
const snapshot = { ...fixture('base'), backgroundWorks: [work] };
it('顶栏在融合模式也能展开后台作品，切换与停止使用准确的作品目录', () => {
  if (snapshot.view.status === 'empty') throw Error();
  const send = vi.fn().mockResolvedValue(true);
  const props = {
    snapshot,
    view: snapshot.view,
    send,
    tick: 0,
    session: { position: { frame: 0, prompterOpen: false }, update: vi.fn() },
    openSettings: vi.fn(),
  };
  expect(
    renderToStaticMarkup(<TopToolbar {...props} snapshot={{ ...snapshot, backgroundWorks: [] }} />),
  ).not.toContain('后台');
  expect(renderToStaticMarkup(<TopToolbar {...props} hideRightActions />)).toContain(
    '后台 1 部制作中',
  );
  vi.spyOn(popup, 'usePopup').mockReturnValue({
    open: true,
    trigger: { current: null },
    panel: { current: null },
    setOpen: vi.fn(),
  });
  const buttons = vi.spyOn(ui, 'Button');
  const works = [
    work,
    ...(['waiting_user', 'completed', 'failed'] as const).map((status) => ({
      ...work,
      status,
      workDirectory: '/' + status,
      workId: status,
    })),
  ];
  const html = renderToStaticMarkup(
    <TopToolbar {...props} snapshot={{ ...snapshot, backgroundWorks: works }} />,
  );
  for (const text of [
    '1 部待确认',
    '镜头练习',
    '制作中',
    '合成中',
    '导出 42%',
    '2 张待审卡',
    '已完成',
    '运行失败',
  ])
    expect(html).toContain(text);
  expect(buttons.mock.calls.filter(([p]) => p.children === '停止')).toHaveLength(2);
  expect(buttons.mock.calls.filter(([p]) => p.children === '关闭')).toHaveLength(2);
  for (const name of ['停止', '关闭', '切过去']) {
    const action = buttons.mock.calls.find(([p]) => p.children === name)?.[0];
    if (!action?.onClick) throw Error(name);
    Reflect.apply(action.onClick, undefined, []);
  }
  expect(send.mock.calls).toEqual([
    [{ type: 'cancel_background_work', workDirectory: work.workDirectory }],
    [{ type: 'cancel_background_work', workDirectory: '/completed' }],
    [{ type: 'open_work', directory: work.workDirectory }],
  ]);
  expect(css).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\(/iu);
});
