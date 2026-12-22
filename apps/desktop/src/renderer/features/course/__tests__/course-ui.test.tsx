import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_STYLE_KITS,
  CourseSnapshotSchema,
  DEFAULT_WORK_VISUAL_THEME,
  DesktopRequestSchema,
} from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import * as ui from '../../../shared/ui';
import { CourseEpisodeBar, CourseSwitcherTrigger, CreateCourseDialog, RecentCourses } from '..';
import { CourseManagerDialog } from '../CourseManagerDialog';
import { CourseProvenancePanel } from '../CourseProvenancePanel';
// 片段保留 Vite 的原始文本加载，同时避开 Vitest 对普通 CSS 模块的替身处理。
import css from '../CourseWorkspace.module.css#source?raw';
import overviewCss from '../CourseOverview.module.css#source?raw';
import switcherCss from '../CourseSwitcher.module.css#source?raw';

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useState: vi.fn(react.useState) };
});

const timestamp = '2026-12-08T02:00:00.000Z';
const episode = {
  episodeId: 'query',
  title: '第二课 请求队列',
  order: 1,
  relativeDir: '02-query',
  exists: true,
  durationTicks: 150_000,
  clipCount: 3,
  needsReviewCount: 2,
  unconfirmedLicenseCount: 1,
};
const course = CourseSnapshotSchema.parse({
  courseDirectory: '/synthetic/course',
  course: {
    schemaVersion: 1,
    metadata: { id: 'course', title: '缓存原理', createdAt: timestamp, updatedAt: timestamp },
    styleTemplate: {
      visualTheme: DEFAULT_WORK_VISUAL_THEME,
      aspectRatio: '16:9',
      fps: { numerator: 30, denominator: 1 },
    },
    episodes: [],
  },
  activeEpisodeId: 'intro',
  episodes: [
    episode,
    { ...episode, title: '第一课 基础', episodeId: 'intro', order: 0, relativeDir: '01-intro' },
    {
      ...episode,
      title: '第三课 调优',
      episodeId: 'tune',
      order: 2,
      relativeDir: '03-tune',
      exists: false,
    },
  ],
  staleHits: [
    {
      episodeId: episode.episodeId,
      episodeTitle: episode.title,
      relativeDir: episode.relativeDir,
      clipId: 'queue',
      clipTitle: '进入队列',
      provenanceId: 'source',
      source: { kind: 'code', file: 'examples/queue.ts', startLine: 2, endLine: 8 },
      startTick: 78_000,
      endTick: 150_000,
      stale: true,
      reason: '源文件内容已变化',
    },
  ],
  lastScannedAt: timestamp,
});

function renderActions(element: React.ReactElement) {
  const buttons = vi.spyOn(ui, 'Button');
  try {
    const html = renderToStaticMarkup(element);
    const props = buttons.mock.calls.map(([button]) => button);
    function button(name: string, index = 0) {
      return props.filter(
        (button) =>
          button.title === name ||
          button['aria-label'] === name ||
          renderToStaticMarkup(<>{button.children}</>).includes(name),
      )[index];
    }
    async function click(name: string, index = 0) {
      const selected = button(name, index);
      if (!selected?.onClick || selected.disabled) throw Error('无法点击：' + name);
      await Reflect.apply(selected.onClick, undefined, []);
    }
    return { html, button, click };
  } finally {
    buttons.mockRestore();
  }
}

function renderForm(element: React.ReactElement) {
  const dialogs = vi.spyOn(ui, 'Dialog');
  try {
    const html = renderToStaticMarkup(element);
    const form = dialogs.mock.calls.at(-1)?.[0].children;
    if (!React.isValidElement<{ onSubmit: () => unknown }>(form)) throw Error('未渲染创建表单');
    return {
      html,
      submit: () =>
        Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault() {}, currentTarget: {} }]),
    };
  } finally {
    dialogs.mockRestore();
  }
}

function sender() {
  return vi.fn<Send>(async (request) => {
    DesktopRequestSchema.parse(request);
    return true;
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('课程工作区', () => {
  it('按顺序展示课节、当前课节、时长及审校状态，并派发切换和风格命令', async () => {
    const send = sender();
    const { button, click, html } = renderActions(<CourseEpisodeBar course={course} send={send} />);

    expect(html.indexOf('第一课 基础')).toBeLessThan(html.indexOf(episode.title));
    expect(html).toContain('00:02.500');
    expect(html).toMatch(/<i aria-hidden="true"><\/i>2 待核对/);
    expect(html).toContain('1 项授权未确认');
    expect(html).toContain('目录缺失');
    expect(button('01-intro')?.['aria-current']).toBe('true');
    expect(button('03-tune')?.disabled).toBe(true);
    expect(button('新建课节')).toBeDefined();

    await click('02-query');
    await click('同步模板');
    await click('存为课程模板');
    await click('关闭课程');
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'open_course_episode', episodeId: 'query' },
      { type: 'apply_course_style', episodeId: 'intro' },
      { type: 'save_course_style_template', episodeId: 'intro' },
      { type: 'close_course' },
    ]);
  });

  it('在课程总览汇总现有课节，并按顺序展示可打开的封面与目录缺失状态', async () => {
    const send = sender();
    const chooseDialog = vi.fn();
    const overview = {
      ...course,
      course: {
        ...course.course,
        metadata: { ...course.course.metadata, description: '从基础到调优' },
      },
      activeEpisodeId: null,
      episodes: [
        ...course.episodes,
        {
          ...episode,
          episodeId: 'recap',
          title: '第四课 回顾',
          relativeDir: '04-recap',
          order: 3,
          durationTicks: 0,
          needsReviewCount: 0,
          unconfirmedLicenseCount: 0,
        },
      ],
    };
    vi.mocked(React.useState).mockImplementationOnce(() => [null, chooseDialog]);
    const { html, button, click } = renderActions(
      <CourseEpisodeBar course={overview} send={send} overview />,
    );
    expect(html).toMatch(/<h1[^>]*>缓存原理<\/h1>/);
    expect(html).toContain('系列课程');
    expect(html).toContain('从基础到调优');
    const summary = html.match(/aria-label="课程统计">(.*?)<\/ul>/)?.[1];
    for (const value of ['共 4 集', '总时长', '>00:05<', '4 待核对', '2 项授权未确认']) {
      expect(summary).toContain(value);
    }
    expect(html.indexOf('第一课 基础')).toBeLessThan(html.indexOf(episode.title));
    const query = renderToStaticMarkup(<>{button('02-query')?.children}</>);
    for (const value of ['第 2 集', '00:02.500', '打开这一集', '2 待核对', '1 项授权未确认']) {
      expect(query).toContain(value);
    }
    expect(renderToStaticMarkup(<>{button('04-recap')?.children}</>)).toContain('状态正常');
    const missing = button('03-tune');
    expect(missing?.disabled).toBe(true);
    const missingCard = renderToStaticMarkup(<>{missing?.children}</>);
    expect(missingCard).toContain('第 3 集');
    expect(missingCard).toContain('目录缺失');
    expect(missingCard).not.toContain('打开这一集');

    expect(button('新建课节')?.variant).toBe('primary');
    expect(button('同步模板')).toBeUndefined();
    expect(button('存为课程模板')).toBeUndefined();
    await click('新建课节');
    await click('扫出处');
    expect(chooseDialog.mock.calls).toEqual([['episode'], ['provenance']]);
    vi.mocked(React.useState).mockImplementationOnce(() => ['provenance', vi.fn()]);
    expect(
      renderToStaticMarkup(<CourseEpisodeBar course={overview} send={send} overview />),
    ).toContain('课程出处反查');
    await click('02-query');
    await click('返回工程库');
    await click('关闭课程');
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'open_course_episode', episodeId: 'query' },
      { type: 'close_course' },
      { type: 'close_course' },
    ]);
  });

  it('从空课程总览创建首节课，并继承课程模板', async () => {
    const send = sender();
    const chooseDialog = vi.fn();
    const empty = { ...course, episodes: [], activeEpisodeId: null };

    vi.mocked(React.useState).mockImplementationOnce(() => [null, chooseDialog]);
    const { html, button, click } = renderActions(
      <CourseEpisodeBar course={empty} send={send} overview />,
    );
    expect(html).toContain('暂无课节');
    expect(html).toContain('共 0 集');
    expect(html).not.toContain('aria-label="课节列表"');
    expect(button('创建第一节课', 1)?.variant).toBe('primary');
    await click('创建第一节课');
    await click('创建第一节课', 1);
    expect(chooseDialog.mock.calls).toEqual([['episode'], ['episode']]);

    vi.mocked(React.useState)
      .mockImplementationOnce(() => ['episode', vi.fn()])
      .mockImplementationOnce(() => [' 缓存介绍 ', vi.fn()]);
    const { submit } = renderForm(<CourseEpisodeBar course={empty} send={send} overview />);
    await submit();
    expect(send).toHaveBeenCalledWith({
      type: 'create_course_episode',
      title: '缓存介绍',
      inheritStyle: true,
    });
  });

  it('按课节渲染过期出处并派发重新扫描及绝对刻度跳转', async () => {
    const send = sender();
    const close = vi.fn();
    const { html, click } = renderActions(
      <CourseProvenancePanel course={course} send={send} close={close} />,
    );
    for (const value of [
      episode.title,
      'examples/queue.ts',
      '代码',
      '00:01.300',
      '源文件内容已变化',
      timestamp,
    ])
      expect(html).toContain(value);

    await click('重新扫描全课出处');
    expect(close).not.toHaveBeenCalled();
    send.mockResolvedValueOnce(false);
    await click('examples/queue.ts');
    expect(close).not.toHaveBeenCalled();
    await click('examples/queue.ts');
    expect(close).toHaveBeenCalledOnce();
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'scan_course_provenance' },
      { type: 'open_course_episode', episodeId: 'query', seekToTick: 78_000 },
      { type: 'open_course_episode', episodeId: 'query', seekToTick: 78_000 },
    ]);
  });

  it('分别展示尚未扫描和扫描后未发现过期出处', () => {
    const props = { send: sender(), close: vi.fn() };
    const draw = (snapshot: typeof course) =>
      renderToStaticMarkup(<CourseProvenancePanel course={snapshot} {...props} />);
    expect(draw({ ...course, lastScannedAt: undefined, staleHits: [] })).toContain('尚未扫描');
    expect(draw({ ...course, staleHits: [] })).toContain('未发现过期出处');
  });

  it('将新建课程的标题、简介、画幅和风格包提交给宿主', async () => {
    const send = sender();
    const close = vi.fn();
    const kit = BUILTIN_STYLE_KITS[3];
    if (!kit) throw Error('缺少内置风格包');
    vi.mocked(React.useState)
      .mockImplementationOnce(() => [' 缓存原理 ', vi.fn()])
      .mockImplementationOnce(() => ['9:16', vi.fn()])
      .mockImplementationOnce(() => [kit.id, vi.fn()]);
    const fields = new FormData();
    fields.set('description', ' 缓存从入门到调优 ');
    vi.stubGlobal(
      'FormData',
      vi.fn(function () {
        return fields;
      }),
    );

    const { submit, html } = renderForm(<CreateCourseDialog send={send} close={close} />);
    for (const value of ['课程标题', '简介', '16:9 横屏', '9:16 竖屏', kit.name])
      expect(html).toContain(value);
    await submit();
    expect(send).toHaveBeenCalledWith({
      type: 'create_course',
      title: '缓存原理',
      description: '缓存从入门到调优',
      styleTemplate: {
        aspectRatio: '9:16',
        fps: { numerator: 30, denominator: 1 },
        visualTheme: kit.visualTheme,
        styleKitId: kit.id,
      },
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it('从最近课程打开目录或移除记录', async () => {
    const send = sender();
    const path = course.courseDirectory;
    const { click } = renderActions(
      <RecentCourses courses={[{ title: '缓存原理', path }]} send={send} />,
    );
    await click(path);
    await click('从最近课程移除 缓存原理');
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'open_course', directory: path },
      { type: 'remove_recent_course', path },
    ]);
  });

  it('顶栏课程切换按钮默认仅占单行，展开弹框后可切换课节与操作模板', async () => {
    const send = sender();
    const compactHtml = renderToStaticMarkup(
      <CourseSwitcherTrigger course={course} currentTitle="第一课 基础" send={send} />,
    );
    expect(compactHtml).toContain('aria-label="切换课节与课程管理"');
    expect(compactHtml).toContain('缓存原理 1/3');
    expect(compactHtml).toContain('第一课 基础');
    expect(compactHtml).not.toContain('role="dialog"');

    vi.mocked(React.useState).mockImplementationOnce(() => ['manager', vi.fn()]);
    const { html, click, button } = renderActions(
      <CourseSwitcherTrigger course={course} currentTitle="第一课 基础" send={send} />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('扫出处');
    expect(button('01-intro')?.['aria-current']).toBe('true');
    expect(button('03-tune')?.disabled).toBe(true);
    await click('02-query');
    await click('存为课程模板');
    await click('同步模板');
    expect(send.mock.calls.map(([request]) => request)).toEqual([
      { type: 'open_course_episode', episodeId: 'query' },
      { type: 'save_course_style_template', episodeId: 'intro' },
      { type: 'apply_course_style', episodeId: 'intro' },
    ]);
  });

  it('课程样式只引用工作台色彩变量', () => {
    for (const sheet of [css, overviewCss, switcherCss]) {
      expect(sheet).toContain('var(--ui-danger)');
      expect(sheet).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i);
    }
  });
});

it.each([
  ['running', '制作中'],
  ['waiting_user', '待确认'],
  ['completed', '已完成'],
  ['failed', '运行失败'],
] as const)('课程管理与总览按完整目录显示 %s 状态', async (status, label) => {
  const send = sender();
  const work = {
    workId: 'w',
    workDirectory: '/synthetic/course/02-query/',
    title: '课节',
    status,
    pendingCardCount: 0,
    updatedAt: timestamp,
  };
  const backgroundWorks = [
    work,
    { ...work, workDirectory: '/other/course/01-intro', workId: 'other' },
  ];
  const overview = renderToStaticMarkup(
    <CourseEpisodeBar course={course} send={send} overview backgroundWorks={backgroundWorks} />,
  );
  expect(overview.split(label)).toHaveLength(2);
  vi.mocked(React.useState).mockImplementationOnce(() => ['manager', vi.fn()]);
  const { html, click } = renderActions(
    <CourseSwitcherTrigger
      course={course}
      currentTitle="第一课"
      send={send}
      backgroundWorks={backgroundWorks}
    />,
  );
  expect(html.split(label)).toHaveLength(2);
  expect(html.indexOf(label)).toBeGreaterThan(html.indexOf('第二课 请求队列'));
  await click('02-query');
  expect(send).toHaveBeenCalledWith({ type: 'open_course_episode', episodeId: 'query' });
});

it.each([true, false])('课节管理弹窗只在切换成功后关闭，打开结果=%s', async (opened) => {
  const buttons = vi.spyOn(ui, 'Button');
  const send = vi.fn<Send>().mockResolvedValue(opened);
  const onClose = vi.fn();
  renderToStaticMarkup(
    <CourseManagerDialog
      course={course}
      episodes={course.episodes}
      backgroundWorks={[]}
      send={send}
      previewing={false}
      onOpenEpisode={vi.fn()}
      onOpenProvenance={vi.fn()}
      onClose={onClose}
    />,
  );
  const target = buttons.mock.calls.find(([props]) => props.title === episode.relativeDir)?.[0];
  if (!target?.onClick) throw Error('缺少课节按钮');
  await Reflect.apply(target.onClick, undefined, []);
  expect(send).toHaveBeenCalledWith({
    type: 'open_course_episode',
    episodeId: episode.episodeId,
  });
  expect(onClose).toHaveBeenCalledTimes(opened ? 1 : 0);
});
