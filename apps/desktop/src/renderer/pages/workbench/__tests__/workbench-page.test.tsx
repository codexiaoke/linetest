import { afterEach, expect, it, vi } from 'vitest';
import { CourseSnapshotSchema, type CourseSnapshot } from '@linetest/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import type { EditorPosition } from '../../../shared/state';
import { WorkbenchPage, previewStartFrame } from '../WorkbenchPage';
import { Dialog, ErrorContext } from '../../../shared/ui';

afterEach(() => {
  vi.unstubAllGlobals();
});

function markup(
  status: 'base' | 'preview',
  layout: Partial<EditorPosition> = {},
  course: CourseSnapshot | null = null,
) {
  const snapshot = { ...fixture(status), course };
  if (snapshot.view.status === 'empty') throw Error('缺少作品');
  return renderToStaticMarkup(
    <WorkbenchPage
      view={snapshot.view}
      snapshot={snapshot}
      session={{ position: { frame: 0, prompterOpen: false, ...layout }, update: () => {} }}
      send={async () => true}
      report={(e) => {
        throw e;
      }}
      openSettings={() => {}}
      captureOpen={false}
      onCaptureOpenChange={() => {}}
    />,
  );
}
it('模态操作失败后，错误条与关闭按钮都位于可交互的对话框内', () => {
  const html = renderToStaticMarkup(
    <ErrorContext.Provider value={{ message: '导出编码器尚未接通', dismiss: () => {} }}>
      <Dialog title="导出 MP4" close={() => {}}>
        开始导出
      </Dialog>
    </ErrorContext.Provider>,
  );
  expect(html).toMatch(
    /<section role="dialog" aria-modal="true"[^>]*>[\s\S]*role="alert"[\s\S]*导出编码器尚未接通[\s\S]*关闭错误提示[\s\S]*<\/section>/,
  );
});
it.each(['base', 'preview'] as const)(
  '%s 状态默认展示三栏、展开多轨时间轴并可收起为分镜条',
  (status) => {
    const html = markup(status);
    for (const label of [
      '资源与大纲',
      '成片预览',
      '多轨语义时间轴',
      'AI 导演',
      'aria-label="时间轴缩放"',
      '吸附到片段边缘和词节点',
      '收起为分镜条',
      'data-track="main"',
      '请确认开场修改',
      '思考过程',
      '移动开场',
      '入点',
      '要使用一个本机工具',
      '等你确认：使用本机工具',
      '允许一次',
      '读取文件',
      '导演想问你',
      '回答后导演会接着做',
      '先不回答',
      '选择讲解方式',
    ])
      expect(html).toContain(label);
    const toolbar = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0];
    expect(toolbar).toMatch(
      /<strong[^>]*>.*<\/strong><span[^>]*>.*<\/span><button[^>]*aria-label="选择创作模板".*aria-label="编辑历史"/,
    );
    expect(html).toContain('aria-label="更多"');
    expect(html).not.toContain('data-compact="true"');
    expect(html).not.toContain('aria-label="片段操作"');
    expect(html).not.toContain('ticks/s');
    expect(html).toMatch(/<iframe[^>]+data-scene-canvas=""[^>]+sandbox=""/);
    const blocked = html.match(
      /<article[^>]+data-status="blocked_by_lock"[\s\S]*?<\/article>/,
    )?.[0];
    expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*>接受<\/button>/);
    expect(html.includes('正在试看修改卡')).toBe(status === 'preview');

    const compact = markup(status, { timelineExpanded: false });
    expect(compact).toContain('data-compact="true"');
    expect(compact).toContain('分镜条');
    expect(compact).toContain('展开多轨');
    expect(compact).not.toContain('吸附到片段边缘和词节点');
  },
);

it('空作品进入专注创作态：隐藏空预览与空时间轴，AI 导演居中占位', () => {
  const base = fixture('base');
  if (base.view.status !== 'base') throw Error('缺少作品');
  const emptyWork = {
    ...base.view.work,
    tracks: base.view.work.tracks.map((t) => ({ ...t, clips: [] })),
  };
  const snapshot = {
    ...base,
    view: { ...base.view, work: emptyWork, timeline: { clips: [], unresolved: [] } },
    session: { ...base.session, messages: [] },
  };
  const html = renderToStaticMarkup(
    <WorkbenchPage
      view={snapshot.view}
      snapshot={snapshot}
      session={{
        position: { frame: 0, prompterOpen: false, resourcesCollapsed: true },
        update: () => {},
      }}
      send={async () => true}
      report={(e) => {
        throw e;
      }}
      openSettings={() => {}}
      captureOpen={false}
      onCaptureOpenChange={() => {}}
    />,
  );
  expect(html).toContain('data-empty-studio="true"');
  expect(html).toContain('data-focused-studio="true"');
  expect(html).not.toContain('data-scene-canvas');
  expect(html).not.toContain('多轨语义时间轴');
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  '资源抽屉收起 %s、智能体收起 %s 时，顶栏与实际面板状态一致',
  (resourcesCollapsed, agentCollapsed) => {
    const html = markup('base', { resourcesCollapsed, agentCollapsed });
    for (const [label, open] of [
      ['切换资源面板', !resourcesCollapsed],
      ['切换智能体侧栏', !agentCollapsed],
    ] as const)
      expect(html).toMatch(
        new RegExp('aria-label="' + label + '"[^>]*aria-expanded="' + open + '"'),
      );
    expect(/id="resource-drawer"[^>]*hidden/.test(html)).toBe(resourcesCollapsed);
    for (const name of ['素材', '包装', '音频', '字幕', '调色', '转场', '审校'])
      expect(html).toContain('aria-label="' + name + '"');
    expect(html.includes('aria-label="AI 导演"')).toBe(!agentCollapsed);
  },
);

it('试看修改卡自动定位起播帧：优先最早改动片段，纯转场定位在接缝前 1 秒', () => {
  const base = fixture('preview');
  if (base.view.status !== 'preview') throw Error('缺少试看视图');
  const firstTiming = base.view.timeline.clips[0];
  expect(firstTiming).toBeDefined();
  if (!firstTiming) return;
  // fixture 默认的试看卡改动第一个片段，应从该片段起播。
  expect(previewStartFrame(base, base.view, base.view.cardId)).toBe(firstTiming.startFrame);

  // 构造仅添加转场的修改卡：定位到后一段起始帧前 1 秒。
  const fps = Math.round(base.view.work.fps.numerator / base.view.work.fps.denominator);
  const laterClip = base.view.timeline.clips.find((c) => c.startFrame > fps);
  if (laterClip) {
    const withTransitionCard = {
      ...base,
      session: {
        ...base.session,
        messages: [
          ...base.session.messages,
          {
            id: 'm-tr',
            role: 'agent' as const,
            createdAt: '2026-12-07T06:56:00.000Z',
            items: [
              {
                kind: 'modification' as const,
                card: {
                  cardId: 'card-tr-only',
                  summary: '仅加转场',
                  status: 'pending' as const,
                  commands: [
                    {
                      type: 'add_transition' as const,
                      transition: {
                        id: 'tr-only',
                        fromClipId: firstTiming.clipId,
                        toClipId: laterClip.clipId,
                        kind: 'fade' as const,
                        durationTicks: 24_000,
                      },
                    },
                  ],
                  stagingScenePaths: [],
                  tunableParams: [],
                },
              },
            ],
          },
        ],
      },
    };
    expect(previewStartFrame(withTransitionCard, base.view, 'card-tr-only')).toBe(
      Math.max(0, laterClip.startFrame - fps),
    );
  }
  // 未知卡回退至第 0 帧。
  expect(previewStartFrame(base, base.view, 'unknown-card')).toBe(0);
});

it('打开课节时在顶栏展示紧凑课程切换入口而不占用主区域高度', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const timestamp = '2026-12-08T02:00:00.000Z';
  const course = CourseSnapshotSchema.parse({
    courseDirectory: '/synthetic/course',
    course: {
      schemaVersion: 1,
      metadata: { id: 'course', title: '缓存原理课', createdAt: timestamp, updatedAt: timestamp },
      styleTemplate: {
        visualTheme: view.work.visualTheme,
        aspectRatio: view.work.aspectRatio,
        fps: view.work.fps,
      },
      episodes: [{ id: 'intro', title: '缓存基础', relativeDir: 'intro', order: 0 }],
    },
    activeEpisodeId: 'intro',
    episodes: [
      {
        episodeId: 'intro',
        title: '缓存基础',
        relativeDir: 'intro',
        order: 0,
        exists: true,
        durationTicks: 60_000,
        clipCount: 1,
        needsReviewCount: 0,
        unconfirmedLicenseCount: 0,
      },
    ],
  });
  const html = markup('base', {}, course);
  expect(html).toContain('aria-label="切换课节与课程管理"');
  expect(html).toContain('缓存原理课');
  expect(html).toMatch(/缓存基础.*aria-label="选择创作模板".*aria-label="编辑历史"/);
  expect(html).not.toContain('aria-label="课程导航"');
  expect(html).toContain('多轨语义时间轴');
  expect(markup('base')).not.toContain('aria-label="切换课节与课程管理"');
});

it('Windows 融合顶栏将导出等全局操作保留在左中顶栏以避开系统窗口按钮', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
  });

  // 融合顶栏：左中 TopToolbar 保留“导出 MP4”且不占窗口右边缘；AI 导演 header 保持 data-fused="true" 承担右上角窗口按钮留白。
  const fused = markup('base');
  expect(fused).toContain('data-fused-header="true"');
  const toolbarMatch = fused.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? '';
  expect(toolbarMatch).toContain('导出 MP4');
  expect(toolbarMatch).not.toContain('data-owns-right-edge="true"');
  const agentMatch = fused.match(/<aside id="agent-sidebar"[\s\S]*?<\/aside>/)?.[0] ?? '';
  expect(agentMatch).toContain('data-fused="true"');
  expect(agentMatch).not.toContain('导出 MP4');

  // 收起 AI 导演后，TopToolbar 铺满整行并接管右上角窗口按钮留白。
  const collapsed = markup('base', { agentCollapsed: true });
  expect(collapsed).toContain('data-owns-right-edge="true"');
});

it('macOS 下融合顶栏继续将全局操作收纳在右侧 AI 导演顶栏中', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    platform: 'MacIntel',
  });
  const fused = markup('base');
  const toolbarMatch = fused.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? '';
  expect(toolbarMatch).not.toContain('导出 MP4');
  const agentMatch = fused.match(/<aside id="agent-sidebar"[\s\S]*?<\/aside>/)?.[0] ?? '';
  expect(agentMatch).toContain('data-fused="true"');
  expect(agentMatch).toContain('导出 MP4');
});
