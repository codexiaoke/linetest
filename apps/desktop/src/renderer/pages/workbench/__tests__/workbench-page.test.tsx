import { expect, it } from 'vitest';
import { CourseSnapshotSchema, type CourseSnapshot } from '@linetest/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import type { EditorPosition } from '../../../shared/state';
import { WorkbenchPage, previewStartFrame } from '../WorkbenchPage';
import { Dialog, ErrorContext } from '../../../shared/ui';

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
it.each(['base', 'preview'] as const)('%s 状态展示三栏、五轨与所有内联交互', (status) => {
  const html = markup(status);
  for (const label of [
    '资源与大纲',
    '成片预览',
    '多轨语义时间轴',
    'ACP 智能体',
    '请确认开场修改',
    '思考过程',
    '移动开场',
    '入点',
    '权限确认',
    '允许一次',
    'assets/sample.png',
    '澄清表单',
    '选择讲解方式',
  ])
    expect(html).toContain(label);
  expect(html).toContain('aria-label="更多"');
  expect(html).toMatch(
    /<button[^>]*aria-pressed="true"[^>]*title="吸附到片段边缘和词节点"[^>]*>[\s\S]*?吸附<\/button>[\s\S]*?aria-label="时间轴缩放"/,
  );
  expect(html).not.toContain('aria-label="片段操作"');
  expect(html).not.toContain('ticks/s');
  expect(html.match(/data-track="/g)).toHaveLength(5);
  expect(html).toMatch(/<iframe[^>]+data-scene-canvas=""[^>]+sandbox=""/);
  const blocked = html.match(/<article[^>]+data-status="blocked_by_lock"[\s\S]*?<\/article>/)?.[0];
  expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*>接受<\/button>/);
  expect(html.includes('正在试看修改卡')).toBe(status === 'preview');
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
    for (const name of ['素材', '元素', '音频', '字幕', '特效', '转场', '批注'])
      expect(html).toContain('aria-label="' + name + '"');
    expect(html.includes('aria-label="ACP 智能体"')).toBe(!agentCollapsed);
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
  expect(html).toContain('缓存基础');
  expect(html).not.toContain('aria-label="课程导航"');
  expect(html).toContain('多轨语义时间轴');
  expect(markup('base')).not.toContain('aria-label="切换课节与课程管理"');
});
