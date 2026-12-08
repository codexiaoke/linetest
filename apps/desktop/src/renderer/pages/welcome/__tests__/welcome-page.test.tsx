import { describe, expect, it } from 'vitest';
import { DEFAULT_WORK_VISUAL_THEME, CourseSnapshotSchema } from '@linetest/contracts';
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
    expect(emptyHtml).toContain('新建课程');
    expect(emptyHtml).toContain('打开课程');
    expect(emptyHtml).not.toContain('最近课程');
    expect(emptyHtml).toContain('暂无最近打开的作品');
    expect(emptyHtml).not.toContain('智能体指令');
    expect(emptyHtml).not.toContain('aria-label="新建作品画幅"');

    const populated = {
      ...empty,
      recentCourses: [{ path: '/synthetic/course', title: '缓存原理课' }],
      recentWorks: [
        { path: '/synthetic/binary-search', title: '二分查找演示', aspectRatio: '16:9' as const },
        { path: '/synthetic/tcp-handshake', title: 'TCP 三次握手', aspectRatio: '9:16' as const },
      ],
    };
    const listHtml = renderToStaticMarkup(
      <WelcomePage snapshot={populated} send={async () => true} openSettings={() => {}} />,
    );
    for (const text of [
      '最近课程',
      '缓存原理课',
      '从最近课程移除 缓存原理课',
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

it('课程已打开但尚无课节时，在欢迎页显示课程总览和首节课入口', () => {
  const timestamp = '2026-12-08T02:00:00.000Z';
  const course = CourseSnapshotSchema.parse({
    courseDirectory: '/synthetic/course',
    course: {
      schemaVersion: 1,
      metadata: { id: 'course', title: '缓存原理课', createdAt: timestamp, updatedAt: timestamp },
      styleTemplate: {
        visualTheme: DEFAULT_WORK_VISUAL_THEME,
        aspectRatio: '16:9',
        fps: { numerator: 30, denominator: 1 },
      },
      episodes: [],
    },
    activeEpisodeId: null,
    episodes: [],
  });
  const html = renderToStaticMarkup(
    <WelcomePage
      snapshot={{ ...fixture('empty'), course }}
      send={async () => true}
      openSettings={() => {}}
    />,
  );
  expect(html).toContain('aria-label="课程总览"');
  expect(html).toContain('缓存原理课');
  expect(html).toContain('创建第一节课');
  expect(html).not.toContain('已有作品');
});
