import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import {
  BUILTIN_DIRECTOR,
  type PreflightComputeInfo,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import {
  formatComputeHeadline,
  formatHardwareTier,
  formatPermissionStatus,
  isAnyDirectorReady,
  type Send,
} from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { StudioPreflightOverlay } from '../index';

vi.mock('react', { spy: true });
afterEach(() => {
  vi.mocked(React.useEffect).mockClear();
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const compute: PreflightComputeInfo = {
  platform: 'darwin',
  arch: 'arm64',
  cpuModel: 'Apple M4',
  cpuCores: 10,
  memoryGb: 24,
  diskFreeBytes: 142 * 1024 ** 3,
  diskTargetPath: '/synthetic',
  recommendedTier: 'full',
  isAppleSilicon: true,
};
const base = fixture('empty');
const completed: WorkbenchSnapshot['preflight'] = {
  ...base.preflight,
  runId: 1,
  status: 'completed',
  compute,
  permissions: { microphone: 'denied', screenRecording: 'not_determined' },
  checks: base.preflight.checks.map((item) => ({
    ...item,
    elapsedMs: 18,
    status: item.id === 'voice' || item.id === 'director' ? 'attention' : 'ready',
    summary: item.id === 'voice' ? '尚未配置配音服务' : '',
  })),
};

function render(patch: Partial<WorkbenchSnapshot['preflight']> = {}) {
  const preflight = { ...completed, ...patch };
  const send = vi.fn<Send>().mockResolvedValue(true);
  const dismiss = vi.fn();
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <StudioPreflightOverlay
      mode={preflight.trigger}
      snapshot={{ ...base, preflight }}
      send={send}
      onDismiss={dismiss}
    />,
  );
  async function click(label: string) {
    const button = buttons.mock.calls.find(([props]) => props.children === label)?.[0];
    if (!button?.onClick || button.disabled) throw Error('无法点击' + label);
    await Reflect.apply(button.onClick, undefined, []);
  }
  return { html, send, click, dismiss };
}

it('摘要去掉处理器商标、频率和代际前缀，保留小数精度并区分空间未知与耗尽', () => {
  expect(formatComputeHeadline(compute)).toBe('Apple M4 · 24 GB 内存 · 可用 142 GB');
  expect(
    formatComputeHeadline({
      ...compute,
      cpuModel: '12th Gen Intel(R) Core(TM) i7-12700H CPU @ 2.30GHz',
      memoryGb: 15.75,
      diskFreeBytes: undefined,
    }),
  ).toBe('Intel Core i7-12700H · 15.8 GB 内存');
  expect(formatComputeHeadline({ ...compute, diskFreeBytes: 0 })).toContain('可用 0 GB');
});

it('硬件档位与系统状态文案覆盖完整契约', () => {
  expect(formatHardwareTier('full')).toEqual({
    label: '本地全量推荐',
    description: '适合流畅运行本地旗舰配音与离线识别模型',
  });
  expect(formatHardwareTier('light').label).toBe('本地轻量推荐');
  expect(formatHardwareTier('cloud_preferred').label).toBe('优先云端服务');
  expect(
    (['granted', 'denied', 'not_determined', 'unknown'] as const).map(formatPermissionStatus),
  ).toEqual(['已授权', '未授权', '用时再询问', '按系统状态']);
});

it('体检后通道配置变更即时生效', () => {
  expect(isAnyDirectorReady(base)).toBe(false);
  expect(
    isAnyDirectorReady({
      ...base,
      agentAvailability: [
        {
          id: 'builtin',
          agent: BUILTIN_DIRECTOR,
          cliCommand: 'pi-acp',
          cliInstalled: true,
          status: 'ready',
          canPrepareAdapter: false,
          preparing: false,
        },
      ],
    }),
  ).toBe(true);
});

it('首开按宿主进度显示四项、时间码和硬件，不展示权限和配置入口', () => {
  const { html } = render({
    status: 'running',
    checks: completed.checks.map((item) =>
      item.id === 'voice'
        ? { ...item, status: 'running', summary: '', elapsedMs: undefined }
        : item,
    ),
  });
  for (const item of completed.checks) expect(html).toContain(item.title);
  for (const text of [
    'PREFLIGHT 00:00:00:00',
    'data-state="checking"',
    '检查中',
    '本地全量推荐',
    '18 ms',
    formatComputeHeadline(compute),
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/麦克风|先跳过|重新体检/);
});

it('快速完成也先展示检查，1200ms 后转到就绪态，再停留 450ms 才自动结束', async () => {
  vi.useFakeTimers();
  // SSR 不执行副作用，记录首开节拍的 setter，再以到时后的状态渲染同一个入口。
  const elapsed = vi.fn();
  const state = vi.mocked(React.useState);
  function clock(value: boolean) {
    state
      .mockReturnValueOnce([undefined, vi.fn()])
      .mockReturnValueOnce([false, vi.fn()])
      .mockReturnValueOnce([value, elapsed]);
  }
  clock(false);
  const start = render({ directorReady: true });
  expect(start.html).not.toContain('片场已就绪');
  expect(start.html).toContain('data-running="true"');
  const effects = vi.mocked(React.useEffect);
  effects.mock.calls[1]?.[0]();
  vi.advanceTimersByTime(1199);
  expect(elapsed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(elapsed).toHaveBeenCalledWith(true);
  effects.mockClear();
  clock(true);
  const { html, send } = render({ directorReady: true });
  expect(html).toContain('片场已就绪');
  effects.mock.calls[2]?.[0]();
  vi.advanceTimersByTime(449);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(send.mock.calls).toEqual([[{ type: 'complete_onboarding' }]]);
});

it('减少动态效果时不等待展示节拍', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const { html, send } = render({ directorReady: true });
  expect(html).toContain('片场已就绪');
  vi.mocked(React.useEffect).mock.calls[2]?.[0]();
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledWith({ type: 'complete_onboarding' });
});

it('无可用通道时内联配置导演，允许跳过且不要求配置配音或识别', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const { html, send, click } = render();
  expect(html).toContain('接通 AI 导演');
  expect(html).toContain('Linetest 内置 AI 导演');
  expect(html).not.toMatch(/配置配音|语音识别|进入创作空间/);
  await click('先跳过，稍后再配');
  expect(send.mock.calls).toEqual([[{ type: 'complete_onboarding' }]]);
});

it('手动复查保留四项、权限与可选声音说明，仅响应主动操作', async () => {
  vi.useFakeTimers();
  const { html, send, dismiss, click } = render({ trigger: 'manual', directorReady: true });
  for (const item of completed.checks) expect(html).toContain(item.title);
  for (const text of [
    '仅读取现状，用时再申请',
    '麦克风 · 未授权',
    '屏幕录制 · 用时再询问',
    '可按需配置',
  ])
    expect(html).toContain(text);
  const effects = vi.mocked(React.useEffect);
  effects.mock.calls[1]?.[0]();
  effects.mock.calls[2]?.[0]();
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  await click('重新体检');
  await click('完成');
  expect(send.mock.calls).toEqual([[{ type: 'run_environment_preflight' }]]);
  expect(dismiss).toHaveBeenCalledOnce();
});

it('已展开配置后通道就绪仍等待点击，保留跳过与进入两个操作', async () => {
  vi.useFakeTimers();
  vi.mocked(React.useState)
    .mockReturnValueOnce([undefined, vi.fn()])
    .mockReturnValueOnce([false, vi.fn()])
    .mockReturnValueOnce([true, vi.fn()])
    .mockReturnValueOnce([true, vi.fn()]);
  const { html, send, click } = render({ directorReady: true });
  vi.mocked(React.useEffect).mock.calls[2]?.[0]();
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).not.toHaveBeenCalled();
  expect(html).toContain('AI 导演已就绪');
  expect(html).toContain('先跳过，稍后再配');
  await click('进入创作空间');
  expect(send.mock.calls).toEqual([[{ type: 'complete_onboarding' }]]);
});
