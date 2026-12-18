import * as React from 'react';
import * as ui from '../../../shared/ui';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixture } from '../../../shared/testing';
import { CaptureDialog } from '../CaptureDialog';
import { TopToolbar } from '../TopToolbar';
import * as catalog from '../useCaptureWindows';

vi.mock('react', { spy: true });
beforeEach(() => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
});
afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const options = { autoCursor: true, autoZoom: false };
function dialog(value = options) {
  return renderToStaticMarkup(
    <CaptureDialog options={value} send={vi.fn()} close={vi.fn()} update={vi.fn()} />,
  );
}
it('窗口列表展示标题、应用和尺寸，两个特效开关反映当前会话选择', () => {
  vi.spyOn(catalog, 'useCaptureWindows').mockReturnValue({
    list: {
      status: 'ready',
      windows: [
        { windowId: 7, title: '节点编辑器', appName: '画图工具', width: 1280, height: 720 },
      ],
    },
    refresh: vi.fn(),
  });
  const html = dialog();
  for (const text of ['搜索窗口', '刷新窗口', '节点编辑器', '画图工具', '1280 × 720', '开始录制'])
    expect(html).toContain(text);
  expect(html).toMatch(/aria-label="开录前 3 秒倒计时" aria-checked="true"/);
  expect(html).toMatch(/aria-label="自动重绘平滑光标与点击波纹" aria-checked="true"/);
  expect(html).toMatch(/aria-label="点击位置自动镜头推近" aria-checked="false"/);
  const changed = dialog({ autoCursor: false, autoZoom: true });
  expect(changed).toMatch(/aria-label="自动重绘平滑光标与点击波纹" aria-checked="false"/);
  expect(changed).toMatch(/aria-label="点击位置自动镜头推近" aria-checked="true"/);
});
it('从工作台开录只提交窗口和录制选项，不指定轨道或入点', async () => {
  vi.spyOn(catalog, 'useCaptureWindows').mockReturnValue({
    list: {
      status: 'ready',
      windows: [{ windowId: 7, pid: 12, title: '窗口', appName: '画图', width: 1280, height: 720 }],
    },
    refresh: vi.fn(),
  });
  vi.mocked(React.useState)
    .mockImplementationOnce(() => ['', vi.fn()])
    .mockImplementationOnce(() => [7, vi.fn()]);
  const buttons = vi.spyOn(ui, 'Button');
  const send = vi.fn().mockResolvedValue(true);
  const close = vi.fn();
  renderToStaticMarkup(
    <CaptureDialog options={options} send={send} close={close} update={vi.fn()} />,
  );
  const start = buttons.mock.calls.find(
    ([p]) => Array.isArray(p.children) && p.children.includes('开始录制'),
  )?.[0];
  if (!start?.onClick || start.disabled) throw Error('未找到可用的录制按钮');
  await Reflect.apply(start.onClick, undefined, []);
  expect(send).toHaveBeenCalledWith({
    type: 'start_capture',
    windowId: 7,
    pid: 12,
    windowTitle: '窗口',
    countdownSeconds: 3,
    ...options,
  });
  expect(close).toHaveBeenCalledOnce();
});
it('权限失败时在对话框内保留后端错误和重试入口', () => {
  vi.spyOn(catalog, 'useCaptureWindows').mockReturnValue({
    list: { status: 'error', message: '请授予屏幕录制权限' },
    refresh: vi.fn(),
  });
  expect(dialog()).toMatch(/role="dialog"[\s\S]*重试[\s\S]*role="alert">请授予屏幕录制权限/);
});
it.each(['export', 'create', 'history', 'jobs', 'save_blueprint'] as const)(
  '录屏选择器与受控面板 %s 同时请求打开时仅渲染拍演示',
  (panel) => {
    const snapshot = fixture('base');
    if (snapshot.view.status === 'empty') throw Error('缺少合成作品');
    const html = renderToStaticMarkup(
      <TopToolbar
        snapshot={snapshot}
        view={snapshot.view}
        send={vi.fn()}
        session={{ position: { frame: 0, prompterOpen: false }, update: vi.fn() }}
        openSettings={vi.fn()}
        tick={0}
        captureOpen
        panel={panel}
        onPanelChange={vi.fn()}
      />,
    );
    expect(html.match(/aria-modal="true"/g)).toHaveLength(1);
    expect(html).toMatch(/<h2[^>]*>拍演示<\/h2>/);
  },
);

it('录制状态显示计时与播放头对应的旁白，离开句尾即清空，空闲时隐藏整条', () => {
  vi.useFakeTimers();
  vi.setSystemTime(75000);
  const snapshot = fixture('base');
  const view = snapshot.view;
  if (view.status === 'empty') throw Error('缺少合成作品');
  const original = view.work.tracks[0]?.clips[0];
  if (!original) throw Error('缺少合成片段');
  const clip = { ...original, activeTakeId: 'take-b' };
  const work = {
    ...view.work,
    tracks: [{ id: 'voice', kind: 'voice', title: '旁白', clips: [clip] }] as const,
  };
  const recording = {
    status: 'recording',
    windowId: 7,
    windowTitle: '节点编辑器',
    startedAtMs: 10000,
    ...options,
  } as const;
  const toolbar = (tick: number, capture: typeof snapshot.capture) =>
    renderToStaticMarkup(
      <TopToolbar
        view={{ ...view, work }}
        snapshot={{ ...snapshot, capture }}
        tick={tick}
        send={vi.fn()}
        openSettings={vi.fn()}
        session={{ position: { frame: 0, prompterOpen: false }, update: vi.fn() }}
      />,
    );
  const html = toolbar(1, recording);
  for (const text of ['录制中', '节点编辑器', '01:05', '完成录制', '取消', '备用旁白'])
    expect(html).toContain(text);
  expect(toolbar(clip.range.endTick, recording)).not.toContain('备用旁白');
  const idle = toolbar(1, { status: 'idle' });
  expect(idle).not.toContain('录制控制');
  expect(idle).not.toContain('Linetest');
  expect(idle).not.toContain('拍演示');
  expect(idle).toMatch(
    /aria-label="首页"[\s\S]*aria-label="切换资源面板"[\s\S]*aria-label="撤销"[\s\S]*aria-label="更多"[\s\S]*aria-label="设置"[\s\S]*aria-label="切换智能体侧栏"[\s\S]*导出 MP4/,
  );
});

it('Windows 上打开拍演示弹窗展示仅 macOS 可用说明且不调用窗口枚举', () => {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    platform: 'Win32',
  });
  const spy = vi.spyOn(catalog, 'useCaptureWindows');
  const html = dialog();
  expect(spy).not.toHaveBeenCalled();
  expect(html).toContain('仅 macOS 可用');
  expect(html).toContain('导入素材');
  expect(html).not.toContain('role="alert"');
});
