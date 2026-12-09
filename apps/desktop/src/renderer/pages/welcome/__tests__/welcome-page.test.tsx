import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CourseSnapshotSchema,
  DEFAULT_WORK_VISUAL_THEME,
  DesktopRequestSchema,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { CoverBridge, CoverBridgeContext } from '../../../shared/state';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { WelcomeLaunch } from '../WelcomeLaunch';
import { WelcomePage } from '../WelcomePage';
import css from '../WelcomePage.module.css#source?raw';

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useEffect: vi.fn(react.useEffect), useState: vi.fn(react.useState) };
});

const workPath = '/Users/example/projects/binary-search';
const coursePath = '/tmp/synthetic-cache/lessons';
const timestamp = '2026-12-08T02:00:00.000Z';
const populated: WorkbenchSnapshot = {
  ...fixture('empty'),
  recentWorks: [
    { path: workPath, title: '二分查找', aspectRatio: '16:9', updatedAt: timestamp },
    { path: '/tmp/cache-debug', title: '请求排查', aspectRatio: '9:16' },
  ],
  recentCourses: [{ path: coursePath, title: '缓存原理课', updatedAt: '2026-12-08T02:30:00.000Z' }],
};

function sender() {
  return vi.fn<Send>(async (request) => {
    DesktopRequestSchema.parse(request);
    return true;
  });
}

function renderWelcome(snapshot = populated, send = sender(), openSettings = vi.fn()) {
  const buttons = vi.spyOn(ui, 'Button');
  const segments = vi.spyOn(ui, 'SegmentedControl');
  const fields = vi.spyOn(ui, 'TextField');
  try {
    const html = renderToStaticMarkup(
      <WelcomePage snapshot={snapshot} send={send} openSettings={openSettings} />,
    );
    const renderedButtons = buttons.mock.calls.map(([props]) => props);
    const renderedSegments = segments.mock.calls.map(([props]) => props);
    const search = fields.mock.calls.find(([props]) => props['aria-label'] === '搜索最近项目')?.[0];
    return {
      html,
      search,
      segment: (label: string) => renderedSegments.find((props) => props.label === label),
      click: async (label: string) => {
        const button = renderedButtons.find(
          (props) =>
            props['aria-label'] === label ||
            props.title === label ||
            renderToStaticMarkup(<>{props.children}</>)
              .replace(/<kbd\b[^>]*>.*?<\/kbd>|<[^>]+>/g, '')
              .trim() === label,
        );
        if (!button?.onClick || button.disabled) throw Error('无法点击：' + label);
        await Reflect.apply(button.onClick, undefined, []);
      },
    };
  } finally {
    buttons.mockRestore();
    segments.mockRestore();
    fields.mockRestore();
  }
}

afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.mocked(React.useEffect).mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('首页创作入口', () => {
  it('从横幅进入创建和打开流程，顶栏保留外观切换及设置入口', async () => {
    const openDialog = vi.fn();
    const openSettings = vi.fn();
    const send = sender();
    vi.mocked(React.useState).mockImplementationOnce(() => [null, openDialog]);
    const { html, click } = renderWelcome(populated, send, openSettings);
    expect(html).toContain('开始创作你的下一部视频');
    expect(html).toContain('⌘N');
    expect(html).toContain('⌘O');
    expect(html).not.toContain('role="dialog"');

    await click('开始创作');
    await click('16:9 横屏');
    await click('9:16 竖屏');
    await click('新建系列课程');
    expect(openDialog.mock.calls).toEqual([['16:9'], ['16:9'], ['9:16'], ['course']]);

    await click('打开本地作品');
    await click('打开系列课程');
    await click('设置');
    expect(openSettings).toHaveBeenCalledOnce();
    expect(send.mock.calls).toEqual([[{ type: 'open_work' }], [{ type: 'open_course' }]]);
    expect(html).toContain('aria-label="工作台外观"');
  });

  it.each(['16:9', '9:16'] as const)('从 %s 入口打开时，表单预选该画幅', (ratio) => {
    vi.mocked(React.useState).mockImplementationOnce(() => [ratio, vi.fn()]);
    const { html } = renderWelcome();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('name="title"');
    expect(html).toContain('name="directory"');
    expect(html).toContain('选择目录并创建');
    expect(html).toContain('aria-pressed="true">' + ratio + (ratio === '16:9' ? ' 横屏' : ' 竖屏'));
  });

  it('新建系列课程入口渲染现有课程表单', () => {
    vi.mocked(React.useState).mockImplementationOnce(() => ['course', vi.fn()]);
    const { html } = renderWelcome();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('课程标题');
    expect(html).toContain('课程成片画幅');
  });

  it('仍可从其他入口使用共用表单，其初始画幅为横屏', () => {
    const html = renderToStaticMarkup(<ui.CreateWorkForm send={sender()} />);
    expect(html).toContain('aria-pressed="true">16:9 横屏</button>');
  });

  it('在欢迎页响应 ⌘N 和 ⌘O，并在离开后移除监听', () => {
    const listeners = new EventTarget();
    vi.stubGlobal('window', listeners);
    vi.stubGlobal('document', { querySelector: () => null });
    vi.stubGlobal('HTMLElement', class {});
    const lifecycle: { dispose?: () => void } = {};
    vi.mocked(React.useEffect).mockImplementationOnce((setup) => {
      const cleanup = setup();
      if (cleanup) lifecycle.dispose = cleanup;
    });

    const send = sender();
    const onDialogChange = vi.fn();
    renderToStaticMarkup(
      <WelcomeLaunch send={send} dialog={null} onDialogChange={onDialogChange} />,
    );
    const shortcut = (key: string, shiftKey = false) => {
      const event = Object.assign(new Event('keydown', { cancelable: true }), {
        key,
        shiftKey,
        metaKey: true,
      });
      listeners.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(shortcut('n')).toBe(true);
    expect(shortcut('o')).toBe(true);
    expect(shortcut('o', true)).toBe(false);
    expect(onDialogChange).toHaveBeenCalledExactlyOnceWith('16:9');
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'open_work' });
    lifecycle.dispose?.();
    expect(shortcut('o')).toBe(false);
  });
});

describe('最近项目画廊', () => {
  it('混排两类项目，按时间排序，路径仅用于打开按钮的提示', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T02:30:30.000Z'));
    const send = sender();
    const { html, click } = renderWelcome(populated, send);
    expect(html.indexOf('title="' + coursePath)).toBeLessThan(html.indexOf('title="' + workPath));
    expect(html.indexOf('title="' + workPath)).toBeLessThan(
      html.indexOf('title="/tmp/cache-debug"'),
    );
    expect(html).toContain('刚刚');
    expect(html).toContain('30 分钟前');
    expect(html.match(new RegExp(workPath, 'g'))).toHaveLength(1);
    expect(html.match(new RegExp(coursePath, 'g'))).toHaveLength(1);
    expect(html).toContain('data-kind="work" data-aspect="16:9"');
    expect(html).toContain('data-kind="work" data-aspect="9:16"');
    expect(html).toContain('>系列课</span>');

    await click(workPath);
    await click(coursePath);
    await click('从最近作品移除 二分查找');
    await click('从最近课程移除 缓存原理课');
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'open_work', directory: workPath },
      { type: 'open_course', directory: coursePath },
      { type: 'remove_recent_work', path: workPath },
      { type: 'remove_recent_course', path: coursePath },
    ]);
  });

  it('显示三种分类和对应数量，并在切换时只展示所选类型', () => {
    let category = 'all';
    const draw = () => {
      vi.mocked(React.useState)
        .mockImplementationOnce(() => [null, vi.fn()])
        .mockImplementationOnce(() => [
          category,
          (next: unknown) => {
            category = String(next);
          },
        ]);
      return renderWelcome();
    };
    const all = draw();
    expect(all.html).toMatch(/全部 <span>3<\/span>/);
    expect(all.html).toMatch(/单集作品 <span>2<\/span>/);
    expect(all.html).toMatch(/系列课程 <span>1<\/span>/);
    all.segment('项目分类')?.onChange('work');
    const works = draw();
    expect(works.html).toContain('二分查找');
    expect(works.html).not.toContain('缓存原理课');
    works.segment('项目分类')?.onChange('course');
    const courses = draw();
    expect(courses.html).toContain('缓存原理课');
    expect(courses.html).not.toContain('二分查找');
    courses.segment('项目分类')?.onChange('all');
    expect(draw().html).toContain('二分查找');
  });

  it('按标题或路径同时搜索作品和课程，并可清空无结果搜索', async () => {
    let query = '';
    const draw = () => {
      vi.mocked(React.useState)
        .mockImplementationOnce(() => [null, vi.fn()])
        .mockImplementationOnce(() => ['all', vi.fn()])
        .mockImplementationOnce(() => [
          query,
          (next: unknown) => {
            query = String(next);
          },
        ]);
      return renderWelcome();
    };
    const searchFor = (value: string) => {
      const onChange = draw().search?.onChange;
      if (!onChange) throw Error('未找到搜索框');
      Reflect.apply(onChange, undefined, [{ target: { value } }]);
      return draw();
    };
    const byPath = searchFor(' CACHE ').html;
    expect(byPath).toContain('请求排查');
    expect(byPath).toContain('缓存原理课');
    expect(byPath).not.toContain('二分查找');
    expect(searchFor('二分').html).toContain('二分查找');
    expect(searchFor('缓存原理').html).toContain('缓存原理课');
    const missing = searchFor('缺失');
    expect(missing.html).toContain('没有匹配的项目');
    await missing.click('清空搜索');
    expect(draw().html).toContain('二分查找');
  });

  it('最近列表为空时提供创作入口', () => {
    const { html } = renderWelcome(fixture('empty'));
    expect(html).toContain('暂无最近打开的作品或课程');
    expect(html.match(/>开始创作(?:<kbd|<\/button>)/g)).toHaveLength(2);
  });
});

it('课程已打开但尚无课节时，在欢迎页显示课程总览和首节课入口', () => {
  const course = CourseSnapshotSchema.parse({
    courseDirectory: coursePath,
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
  const { html } = renderWelcome({ ...fixture('empty'), course });
  expect(html).toContain('aria-label="课程总览"');
  expect(html).toContain('缓存原理课');
  expect(html).toContain('创建第一节课');
  expect(html).not.toContain('最近项目');
  expect(html).not.toContain('开始创作');
});

it('展示作品封面与竖屏模糊底板，支持自定义封面和恢复默认首帧', async () => {
  const send = sender();
  const bridge = new CoverBridge({
    readProjectCover: async (kind, directory) => {
      if (kind === 'work' && directory === workPath)
        return { mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]), source: 'custom' };
      if (kind === 'work' && directory === '/tmp/cache-debug')
        return { mimeType: 'image/jpeg', bytes: new Uint8Array([4, 5, 6]), source: 'first_frame' };
      return null;
    },
  });
  let seq = 0;
  const createUrl = vi
    .spyOn(URL, 'createObjectURL')
    .mockImplementation(() => `blob:cover-${++seq}`);
  const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    await bridge.read('work', workPath, 0);
    await bridge.read('work', '/tmp/cache-debug', 0);
    const buttons = vi.spyOn(ui, 'Button');
    const html = renderToStaticMarkup(
      <CoverBridgeContext.Provider value={bridge}>
        <WelcomePage snapshot={populated} send={send} openSettings={vi.fn()} />
      </CoverBridgeContext.Provider>,
    );
    const renderedButtons = buttons.mock.calls.map(([props]) => props);
    buttons.mockRestore();

    expect(html).toContain('data-cover-source="custom"');
    expect(html).toContain('data-cover-source="first_frame"');
    expect(html).toContain('data-portrait="true"');
    expect(html).toContain('src="blob:cover-1"');
    expect(html).toContain('src="blob:cover-2"');
    expect(html).toContain('aria-label="恢复默认首帧 二分查找"');
    expect(html).not.toContain('aria-label="恢复默认首帧 请求排查"');

    const customBtn = renderedButtons.find(
      (props) => props['aria-label'] === '自定义封面 二分查找',
    );
    const resetBtn = renderedButtons.find(
      (props) => props['aria-label'] === '恢复默认首帧 二分查找',
    );
    expect(customBtn?.onClick).toBeDefined();
    expect(resetBtn?.onClick).toBeDefined();
    if (customBtn?.onClick) await Reflect.apply(customBtn.onClick, undefined, []);
    if (resetBtn?.onClick) await Reflect.apply(resetBtn.onClick, undefined, []);
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'set_project_cover', kind: 'work', directory: workPath },
      { type: 'clear_project_cover', kind: 'work', directory: workPath },
    ]);
  } finally {
    bridge.dispose();
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  }
});

it('欢迎页样式通过语义变量着色', () => {
  expect(css).toContain('var(--ui-accent)');
  expect(css).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i);
});
