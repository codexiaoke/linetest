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
import { RECENT_PROJECTS_PAGE_SIZE, WelcomePage } from '../WelcomePage';
import { recipe, templates, thumbnailDataUrl } from './template-fixture';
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

function renderWelcome(
  snapshot = populated,
  send = sender(),
  openSettings = vi.fn(),
  bridge?: CoverBridge,
) {
  const buttons = vi.spyOn(ui, 'Button');
  const segments = vi.spyOn(ui, 'SegmentedControl');
  const areas = vi.spyOn(ui, 'TextArea');
  const fields = vi.spyOn(ui, 'TextField');
  const menus = vi.spyOn(ui, 'DropdownMenu');
  try {
    const page = <WelcomePage snapshot={snapshot} send={send} openSettings={openSettings} />;
    const html = renderToStaticMarkup(
      <CoverBridgeContext value={bridge}>{page}</CoverBridgeContext>,
    );
    const renderedButtons = buttons.mock.calls.map(([props]) => props);
    const renderedSegments = segments.mock.calls.map(([props]) => props);
    const more = menus.mock.calls.find(([props]) => props.label === '更多')?.[0];
    const search = fields.mock.calls.find(([props]) => props['aria-label'] === '搜索最近项目')?.[0];
    return {
      html,
      search,
      input: areas.mock.calls[0]?.[0],
      segment: (label: string) => renderedSegments.find((props) => props.label === label),
      click: async (label: string) => {
        const item = more?.items.find((item) => item.label === label);
        if (item) return item.run();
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
    areas.mockRestore();
    fields.mockRestore();
    menus.mockRestore();
  }
}

afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.mocked(React.useEffect).mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** 静态渲染只回放关注的状态槽，下一次绘制读取控件实际写回的值。 */
function replay(states: unknown[]) {
  states.forEach((value, index) => {
    vi.mocked(React.useState).mockImplementationOnce(() => [
      value,
      (next: unknown) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next;
      },
    ]);
  });
}

function projects(page = 1) {
  const states = [null, '16:9', false, undefined, '', 'all', '', page];
  return {
    draw(snapshot = populated, bridge?: CoverBridge) {
      replay(states);
      return renderWelcome(snapshot, sender(), vi.fn(), bridge);
    },
    page: () => states[7],
    category: () => states[5],
    query: () => states[6],
  };
}

describe('首页创作入口', () => {
  it('从横幅一步直达创建和打开流程，顶栏保留外观切换及设置入口', async () => {
    const openDialog = vi.fn();
    const openSettings = vi.fn();
    const send = sender();
    vi.mocked(React.useState).mockImplementationOnce(() => [null, openDialog]);
    const { html, click } = renderWelcome(populated, send, openSettings);
    expect(html).toContain('最近作品');
    expect(Array.from(html.matchAll(/<section [^>]*aria-label="([^"]+)"/g), (m) => m[1])).toEqual([
      '新建作品',
      '最近项目',
    ]);
    expect(html).not.toContain('aria-label="灵感示例"');
    expect(html).toContain('aria-label="描述你想做的视频"');
    expect(html).toContain('aria-label="新建画幅比例"');
    expect(html).toContain('⌘O');
    expect(html).not.toContain('role="dialog"');

    await click('空白进入');
    await click('新建系列课程');
    expect(openDialog.mock.calls).toEqual([['course']]);

    await click('打开本地作品');
    await click('打开系列课程');
    await click('设置');
    expect(openSettings).toHaveBeenCalledOnce();
    expect(send.mock.calls).toEqual([
      [{ type: 'create_work', title: '未命名作品', aspectRatio: '16:9', useDefaultLibrary: true }],
      [{ type: 'open_work' }],
      [{ type: 'open_course' }],
    ]);
    expect(html).toContain('aria-label="工作台外观"');
  });

  it('无历史系列课程时，首屏隐藏课程按钮和项目分类筛选条，将其收纳到「更多」菜单', () => {
    const worksOnly: WorkbenchSnapshot = {
      ...populated,
      recentCourses: [],
    };
    const { html } = renderWelcome(worksOnly);
    expect(html).not.toContain('aria-label="项目分类"');
    expect(html).not.toContain('>单集作品</span>');
    expect(html).toContain('aria-label="更多"');
  });

  it.each(['16:9', '9:16'] as const)('从 %s 入口打开时，表单预选该画幅', (ratio) => {
    vi.mocked(React.useState).mockImplementationOnce(() => [ratio, vi.fn()]);
    const { html } = renderWelcome();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('name="title"');
    expect(html).toContain('name="directory"');
    expect(html).toContain('开始创作');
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
    vi.mocked(React.useState).mockImplementationOnce(() => [null, onDialogChange]);
    renderWelcome(populated, send);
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

function manyProjects(works: number, courses: number, prefix: string): WorkbenchSnapshot {
  const entry = (index: number) => ({
    path: '/tmp/synthetic-page/item-' + index,
    title: prefix + ' ' + String(index).padStart(2, '0'),
    aspectRatio: '16:9' as const,
    updatedAt: new Date(Date.parse(timestamp) - index * 60_000).toISOString(),
  });
  return {
    ...fixture('empty'),
    recentWorks: Array.from({ length: works }, (_, i) => entry(i + 1)),
    recentCourses: Array.from({ length: courses }, (_, i) => entry(works + i + 1)),
  };
}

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
    const { draw } = projects();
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

  it('移除最后一门课程后，直接显示剩余作品', () => {
    const { draw } = projects();
    draw().segment('项目分类')?.onChange('course');
    const { html } = draw({ ...populated, recentCourses: [] });
    expect(html).not.toContain('项目分类');
    expect(html).toContain('二分查找');
  });

  it('按标题或路径同时搜索作品和课程，并可清空无结果搜索', async () => {
    const { draw } = projects();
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

  it('临时目录中的项目卡片展示「临时位置」徽标及悬停提示，普通目录卡片不显示', () => {
    const snapshot: WorkbenchSnapshot = {
      ...fixture('empty'),
      recentWorks: [
        {
          path: '/Users/example/Movies/Linetest/normal-work',
          title: '持久作品',
          updatedAt: timestamp,
        },
        { path: '/tmp/volatile-work', title: '临时作品', updatedAt: timestamp },
      ],
      recentCourses: [
        {
          path: '/var/folders/ab/cd/T/volatile-course',
          title: '临时课程',
          updatedAt: timestamp,
        },
      ],
    };
    const { html } = renderWelcome(snapshot);
    const cards = html.split('<li ').slice(1);
    const normalCard = cards.find((chunk) => chunk.includes('持久作品'));
    const tempWorkCard = cards.find((chunk) => chunk.includes('临时作品'));
    const tempCourseCard = cards.find((chunk) => chunk.includes('临时课程'));

    expect(normalCard).toBeDefined();
    expect(normalCard).not.toContain('临时位置');
    expect(tempWorkCard).toContain('临时位置');
    expect(tempWorkCard).toContain('title="系统可能自动清理此目录，建议把作品文件夹移到作品库"');
    expect(tempCourseCard).toContain('临时位置');
    expect(tempCourseCard).toContain('title="系统可能自动清理此目录，建议把作品文件夹移到作品库"');
  });

  it('最近列表为空时提供创作入口', () => {
    const { html } = renderWelcome(fixture('empty'));
    expect(html).toContain('aria-label="灵感示例"');
    expect(html).toContain('App 操作演示');
    expect(html).not.toMatch(/暂无最近打开|搜索最近项目|最近作品/);
    expect(html.match(/>开始创作</g)).toHaveLength(1);
    expect(html).toContain('打开本地作品');
    expect(html).toContain('空白进入');
  });

  it('25 个条目按 12 条分页展示，翻页显示剩余条目，仅当前页触发封面读取且分类计数保持总数', async () => {
    expect(RECENT_PROJECTS_PAGE_SIZE).toBe(12);
    const many = manyProjects(20, 5, '合成项目');
    const bridge = new CoverBridge({ readProjectCover: async () => null });
    const peekSpy = vi.spyOn(bridge, 'peek');
    const gallery = projects();
    const draw = () => {
      peekSpy.mockClear();
      return gallery.draw(many, bridge);
    };
    const cardTitles = (html: string) =>
      Array.from(html.matchAll(/<strong>(合成项目 \d{2})<\/strong>/g), (match) => match[1]);

    try {
      const page1 = draw();
      expect(page1.html).toContain('aria-label="最近项目分页"');
      expect(page1.html).toContain('第 <strong>1</strong> / 3 页');
      expect(page1.html).toMatch(/全部 <span>25<\/span>/);
      expect(page1.html).toMatch(/单集作品 <span>20<\/span>/);
      expect(page1.html).toMatch(/系列课程 <span>5<\/span>/);
      expect(cardTitles(page1.html)).toEqual(
        Array.from({ length: 12 }, (_, i) => `合成项目 ${String(i + 1).padStart(2, '0')}`),
      );
      expect(peekSpy).toHaveBeenCalledTimes(12);
      await expect(page1.click('上一页')).rejects.toThrow('无法点击：上一页');

      await page1.click('下一页');
      expect(gallery.page()).toBe(2);
      const page2 = draw();
      expect(page2.html).toContain('第 <strong>2</strong> / 3 页');
      expect(cardTitles(page2.html)).toEqual(
        Array.from({ length: 12 }, (_, i) => `合成项目 ${String(i + 13).padStart(2, '0')}`),
      );
      expect(peekSpy).toHaveBeenCalledTimes(12);

      await page2.click('下一页');
      expect(gallery.page()).toBe(3);
      const page3 = draw();
      expect(page3.html).toContain('第 <strong>3</strong> / 3 页');
      expect(cardTitles(page3.html)).toEqual(['合成项目 25']);
      expect(peekSpy).toHaveBeenCalledTimes(1);
      await expect(page3.click('下一页')).rejects.toThrow('无法点击：下一页');

      await page3.click('上一页');
      expect(gallery.page()).toBe(2);
    } finally {
      bridge.dispose();
    }
  });

  it('条目不足两页时不渲染分页控件', () => {
    expect(renderWelcome(populated).html).not.toContain('aria-label="最近项目分页"');
    const { html } = renderWelcome(manyProjects(RECENT_PROJECTS_PAGE_SIZE, 0, '单页作品'));
    expect(html).not.toContain('aria-label="最近项目分页"');
    expect(html).toContain('单页作品 12');
  });

  it('切换分类或修改搜索词时自动回到第 1 页', async () => {
    const many = manyProjects(15, 2, '作品');
    const gallery = projects(2);
    const draw = () => gallery.draw(many);
    const initial = draw();
    expect(initial.html).toContain('第 <strong>2</strong> / 2 页');
    initial.segment('项目分类')?.onChange('work');
    expect(gallery.category()).toBe('work');
    expect(gallery.page()).toBe(1);
    expect(draw().html).toContain('第 <strong>1</strong> / 2 页');

    // 先翻到第 2 页，再输入搜索词应回到第 1 页。
    await draw().click('下一页');
    expect(gallery.page()).toBe(2);
    const onChange = draw().search?.onChange;
    if (!onChange) throw Error('未找到搜索框');
    Reflect.apply(onChange, undefined, [{ target: { value: '作品' } }]);
    expect(gallery.query()).toBe('作品');
    expect(gallery.page()).toBe(1);
    expect(draw().html).toContain('第 <strong>1</strong> / 2 页');
  });

  it('删除条目导致当前页超出总页数时，自动夹回最后一页并同步页码', () => {
    const makeSnapshot = (count: number) => manyProjects(count, 0, '夹紧作品');
    const gallery = projects(3);
    vi.stubGlobal('window', new EventTarget());
    const effects: Array<() => void> = [];
    vi.mocked(React.useEffect).mockImplementation((setup) => {
      effects.push(() => {
        const cleanup = setup();
        if (cleanup) cleanup();
      });
    });

    const draw = (snapshot: WorkbenchSnapshot) => {
      effects.length = 0;
      return gallery.draw(snapshot);
    };
    const cardTitles = (html: string) =>
      Array.from(html.matchAll(/<strong>(夹紧作品 \d{2})<\/strong>/g), (match) => match[1]);

    // 原先停在第 3 页（25 条），删掉最后 1 条后仅剩 24 条（共 2 页），立即渲染第 2 页并同步页码为 2。
    const shrunkToTwoPages = draw(makeSnapshot(24));
    expect(shrunkToTwoPages.html).toContain('第 <strong>2</strong> / 2 页');
    expect(cardTitles(shrunkToTwoPages.html)).toEqual(
      Array.from({ length: 12 }, (_, i) => `夹紧作品 ${String(i + 13).padStart(2, '0')}`),
    );
    effects.forEach((run) => run());
    expect(gallery.page()).toBe(2);

    // 继续删到只剩 12 条（共 1 页），夹回第 1 页并隐藏分页控件。
    const shrunkToOnePage = draw(makeSnapshot(12));
    expect(shrunkToOnePage.html).not.toContain('aria-label="最近项目分页"');
    expect(cardTitles(shrunkToOnePage.html)).toEqual(
      Array.from({ length: 12 }, (_, i) => `夹紧作品 ${String(i + 1).padStart(2, '0')}`),
    );
    effects.forEach((run) => run());
    expect(gallery.page()).toBe(1);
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
    const { html, click } = renderWelcome(populated, send, vi.fn(), bridge);
    expect(html).toContain('data-cover-source="custom"');
    expect(html).toContain('data-cover-source="first_frame"');
    expect(html).toContain('data-portrait="true"');
    expect(html).toContain('src="blob:cover-1"');
    expect(html).toContain('src="blob:cover-2"');
    expect(html).toContain('aria-label="恢复默认首帧 二分查找"');
    expect(html).not.toContain('aria-label="恢复默认首帧 请求排查"');

    await click('自定义封面 二分查找');
    await click('恢复默认首帧 二分查找');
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

it('首页不展示模板，更多菜单可导入和使用个人模板，保留画幅、风格和输入', async () => {
  const send = sender();
  const states = [null, '16:9', false, undefined, ''];
  const draw = () => {
    replay(states);
    return renderWelcome({ ...populated, templates, templateNotice: '导入完成' }, send);
  };
  for (const snapshot of [fixture('empty'), { ...populated, recentCourses: [] }, populated]) {
    const { html } = renderWelcome({ ...snapshot, templates });
    expect(html).not.toMatch(/成片配方|模板题材|新品登场|漫游|导入模板包/);
    expect(html).toContain('aria-label="更多"');
  }
  await draw().click('我的成片模板');
  const dialog = draw();
  expect(dialog.html).toContain('role="dialog"');
  expect(dialog.html).toMatch(/role="status"[^>]*>导入完成/);
  expect(dialog.html).not.toContain('新品登场');
  expect(dialog.html).toContain('src="' + thumbnailDataUrl + '"');
  expect(dialog.html).toContain('深空流光');
  await dialog.click('导入模板包');
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'import_template_pack' });
  send.mockClear();
  const ids = { blueprintId: 'tour', styleKitId: recipe.defaultStyleKitId };
  const create = { type: 'create_work', aspectRatio: '9:16', useDefaultLibrary: true, ...ids };
  await draw().click('用模板新建 漫游');
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...create, title: '漫游' });
  send.mockClear();
  await draw().click('套用模板 漫游');
  const selected = draw();
  expect(selected.html).not.toContain('role="dialog"');
  expect(selected.input?.placeholder).toBe(recipe.examplePrompt);
  expect(selected.segment('新建画幅比例')?.value).toBe('9:16');
  const text = '我的相机';
  const change = selected.input?.onChange;
  if (!change) throw Error('缺少输入框');
  Reflect.apply(change, undefined, [{ target: { value: text } }]);
  await draw().click('清除模板 漫游');
  expect(draw().input?.value).toBe(text);
  expect(draw().input?.placeholder).not.toBe(recipe.examplePrompt);
  await draw().click('我的成片模板');
  await draw().click('套用模板 漫游');
  expect(send).not.toHaveBeenCalled();
  const enter = draw().input?.onKeyDown;
  if (!enter) throw Error('缺少回车事件');
  Reflect.apply(enter, undefined, [{ key: 'Enter', nativeEvent: {}, preventDefault: vi.fn() }]);
  await Promise.resolve();
  expect(send.mock.calls).toEqual([[{ ...create, title: text }], [{ type: 'send_prompt', text }]]);
});
