import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CreateWorkForm } from '../../../shared/ui';
import { fixture } from '../../../shared/testing';
import { WelcomePage } from '../WelcomePage';

describe('首页工程库', () => {
  it('默认不平铺新建表单，无记录时展示空态，有记录时展示卡片、画幅与移除按钮', () => {
    const empty = fixture('empty');
    const emptyHtml = renderToStaticMarkup(
      <WelcomePage snapshot={empty} send={async () => true} openSettings={() => {}} />,
    );
    expect(emptyHtml).toContain('新建作品');
    expect(emptyHtml).toContain('打开已有作品');
    expect(emptyHtml).toContain('暂无最近打开的作品');
    expect(emptyHtml).not.toContain('智能体指令');
    expect(emptyHtml).not.toContain('aria-label="新建作品画幅"');

    const populated = {
      ...empty,
      recentWorks: [
        { path: '/synthetic/binary-search', title: '二分查找演示', aspectRatio: '16:9' as const },
        { path: '/synthetic/tcp-handshake', title: 'TCP 三次握手', aspectRatio: '9:16' as const },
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
      '16:9',
      '9:16',
      '搜索最近作品',
      '从列表移除 二分查找演示',
    ])
      expect(listHtml).toContain(text);
  });

  it('新建作品弹窗表单包含标题、画幅与可选保存位置，默认引导选择目录创建', () => {
    const html = renderToStaticMarkup(<CreateWorkForm send={async () => true} />);
    for (const text of [
      'name="title"',
      'name="directory"',
      '16:9 横屏',
      '9:16 竖屏',
      '选择目录并创建',
    ])
      expect(html).toContain(text);
  });
});
