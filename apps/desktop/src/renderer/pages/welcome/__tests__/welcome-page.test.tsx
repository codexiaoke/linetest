import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { WelcomePage } from '../WelcomePage';

describe('首页已有作品列表', () => {
  it('无历史记录时展示诚实空态，有记录时展示标题、路径与移除按钮', () => {
    const empty = fixture('empty');
    const emptyHtml = renderToStaticMarkup(
      <WelcomePage snapshot={empty} send={async () => true} openSettings={() => {}} />,
    );
    expect(emptyHtml).toContain('已有作品');
    expect(emptyHtml).not.toContain('智能体指令');
    expect(emptyHtml).toContain('aria-label="新建作品画幅"');
    expect(emptyHtml).toContain('暂无最近打开的作品');

    const populated = {
      ...empty,
      recentWorks: [
        { path: '/synthetic/binary-search', title: '二分查找演示' },
        { path: '/synthetic/tcp-handshake', title: 'TCP 三次握手' },
      ],
    };
    const listHtml = renderToStaticMarkup(
      <WelcomePage snapshot={populated} send={async () => true} openSettings={() => {}} />,
    );
    for (const text of [
      '二分查找演示',
      '/synthetic/binary-search',
      'TCP 三次握手',
      '/synthetic/tcp-handshake',
      '从列表移除 二分查找演示',
    ])
      expect(listHtml).toContain(text);
  });
});
