import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as routerHooks from 'react-router';
import * as workbench from '../../pages/workbench';
import { fixture } from '../../shared/testing';
import { AppRouter } from '../AppRouter';
import { workKey, type EditorPosition } from '../../shared/state';
import { StartupSplash, WorkbenchRoot } from '../DesktopApp';

// SSR 不运行导航副作用。保留真实路由匹配和相对地址解析，记录 Navigate 的目标与替换语义。
vi.mock('react-router', async (importOriginal) => {
  const router = await importOriginal<typeof import('react-router')>();
  return {
    ...router,
    Navigate: (props: import('react-router').NavigateProps) => {
      const path = router.useResolvedPath(
        props.to,
        props.relative ? { relative: props.relative } : {},
      );
      return <output data-replace={props.replace}>{path.pathname}</output>;
    },
  };
});
function markup(
  status: 'empty' | 'base' | 'preview',
  path?: string,
  theme: 'dark' | 'light' = 'dark',
  position: EditorPosition = { frame: 0, prompterOpen: false },
) {
  const snapshot = fixture(status, theme);
  return renderToStaticMarkup(
    <WorkbenchRoot snapshot={snapshot}>
      <AppRouter
        snapshot={snapshot}
        initialEntries={path ? [path] : undefined}
        session={{ position, update: () => {} }}
        send={async () => true}
        report={(e) => {
          throw e;
        }}
      />
    </WorkbenchRoot>,
  );
}

it('反复打开设置和语音识别复用当前历史项，避免内存路由随次数增长', () => {
  const navigate = vi.fn();
  const hook = vi.spyOn(routerHooks, 'useNavigate').mockReturnValue(navigate);
  const page = vi.spyOn(workbench, 'WorkbenchPage');
  try {
    markup('base', '/workbench');
    const props = page.mock.calls[0]?.[0];
    if (!props?.openRecognitionSettings) throw Error('未接入工作台设置入口');
    props.openSettings();
    props.openRecognitionSettings();
    expect(navigate.mock.calls).toEqual([
      ['/settings/general', { replace: true }],
      ['/settings/recognition', { replace: true }],
    ]);
  } finally {
    page.mockRestore();
    hook.mockRestore();
  }
});

it('空态首页提供一步新建入口和打开已有作品，不显示空列表', () => {
  const html = markup('empty');
  for (const text of [
    '会说话，就会做视频',
    '新建作品',
    '打开本地作品',
    'aria-keyshortcuts="Meta+N Control+N"',
    '⌘O',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('aria-label="最近项目"');
  expect(html).not.toContain('name="directory"');
  expect(html).not.toContain('data-scene-canvas');
  expect(html).not.toContain('aria-label="AI 导演"');
});

it.each([
  ['empty', '/workbench', '/welcome'],
  ['base', '/welcome', '/workbench'],
  ['preview', '/welcome', '/workbench'],
  ['empty', '/other', '/welcome'],
  ['base', '/other', '/workbench'],
  ['empty', '/settings', '/settings/general'],
  ['base', '/settings/missing', '/settings/general'],
] as const)('%s 访问 %s 时替换为 %s', (status, path, destination) => {
  expect(markup(status, path)).toContain(
    '<output data-replace="true">' + destination + '</output>',
  );
});
it.each([
  ['empty', '返回首页'],
  ['base', '返回工作台'],
  ['preview', '返回工作台'],
] as const)('设置页保留 %s 并给出对应返回入口', (status, label) => {
  const html = markup(status, '/settings/plugins');
  expect(html).toContain('扩展能力');
  expect(html).toContain(label);
});
it.each(['dark', 'light'] as const)('工作台根节点应用 %s，剪辑台可进入设置', (theme) => {
  const html = markup('base', '/workbench', theme);
  expect(html).toMatch(new RegExp('id="workbench"[^>]*data-theme="' + theme + '"'));
  expect(html).toContain('成片监看');
  expect(html).toContain('aria-label="设置"');
});

it('托盘录屏入口复用窗口选择器，试看中的工作台不会打开它', ({ onTestFinished }) => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  expect(markup('base', '/workbench?capture=1')).toContain('aria-label="可录制窗口"');
  expect(markup('preview', '/workbench?capture=1')).not.toContain('aria-label="可录制窗口"');
});

it('从设置返回工作台时重新挂载选中片段、绝对帧与提词器', () => {
  const html = markup('base', '/workbench', 'light', {
    frame: 17,
    selectedClipId: 'intro',
    prompterOpen: true,
  });
  expect(html).toContain('title="第 17 帧 · 1920×1080"');
  expect(html).not.toContain('aria-label="选中片段快捷条"');
  expect(html).toContain('aria-label="片段操作"');
  expect(html).toContain('aria-label="采用候选"');
  expect(html).toContain('v1 · 候选 A');
  expect(html).toContain('这段满意，定稿');
  expect(html).toContain('aria-label="片段详情与元素锁"');
  expect(html).toContain('A/B 对比');
  expect(html).toContain('aria-label="关闭提词器"');
});
it('同一作品的基础与试看快照共用身份，换目录、换作品或关闭都会切断编辑会话', () => {
  const view = fixture('base').view;
  if (view.status === 'empty') throw Error('缺少作品');
  expect(workKey(fixture('preview', 'light').view)).toBe(workKey(view));
  expect(workKey({ ...view, workDirectory: '/synthetic/copy' })).not.toBe(workKey(view));
  expect(
    workKey({
      ...view,
      work: { ...view.work, metadata: { ...view.work.metadata, id: 'replacement' } },
    }),
  ).not.toBe(workKey(view));
  expect(workKey(fixture('empty').view)).not.toBe(workKey(view));
});

it('启动与刷新过渡画面在正常加载时不闪现生硬重载按钮，报错时展示明确重试入口', () => {
  const loadingHtml = renderToStaticMarkup(
    <WorkbenchRoot snapshot={undefined}>
      <StartupSplash error="" onReload={() => {}} />
    </WorkbenchRoot>,
  );
  expect(loadingHtml).toContain('Linetest');
  expect(loadingHtml).toContain('正在准备创作空间…');
  expect(loadingHtml).toContain('data-state="loading"');
  expect(loadingHtml).not.toContain('重新载入');

  const errorHtml = renderToStaticMarkup(
    <WorkbenchRoot snapshot={undefined}>
      <StartupSplash error="IPC 通道已断开" onReload={() => {}} />
    </WorkbenchRoot>,
  );
  expect(errorHtml).toContain('data-state="error"');
  expect(errorHtml).toContain('无法连接本地工作台');
  expect(errorHtml).toContain('重新载入');
});

it('同窗口刷新时从 sessionStorage 恢复当前设置子页而不退回首页', () => {
  const store = new Map<string, string>([['linetest:last-route', '/settings/speech']]);
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
  try {
    const html = markup('empty');
    expect(html).toContain('还没有配置配音');
    expect(html).toContain('aria-current="page"');
  } finally {
    vi.unstubAllGlobals();
  }
});
