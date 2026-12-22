import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import * as state from '../../shared/state';
import { fixture } from '../../shared/testing';
import { DesktopApp } from '../DesktopApp';

afterEach(() => vi.restoreAllMocks());

function render(onboardingCompleted: boolean, patch: Partial<WorkbenchSnapshot['preflight']>) {
  const base = fixture('empty');
  const snapshot = { ...base, onboardingCompleted, preflight: { ...base.preflight, ...patch } };
  vi.spyOn(state, 'useWorkSnapshot').mockReturnValue({
    snapshot,
    send: vi.fn(),
    report: vi.fn(),
    error: '',
    unsentPrompt: undefined,
    setUnsentPrompt: vi.fn(),
    setError: vi.fn(),
  });
  const html = renderToStaticMarkup(
    <DesktopApp
      bridge={{ getSnapshot: async () => snapshot, dispatch: vi.fn(), subscribeSnapshot: vi.fn() }}
    />,
  );
  expect(html).toContain('会说话，就会做视频');
  return html;
}

it.each([
  [true, 'running', 'first_run', 1],
  [true, 'completed', 'first_run', 1],
  [false, 'idle', 'first_run', 0],
  [true, 'idle', 'manual', 0],
] as const)('已引导 %s、%s 的 %s 第 %i 轮直接显示首页', (completed, status, trigger, runId) => {
  const html = render(completed, { status, trigger, runId });
  expect(html).not.toContain('aria-label="片场环境体检"');
  expect(html).not.toContain('inert=""');
});

it('首开运行时保留路由挂载，禁止背景交互', () => {
  const html = render(false, { status: 'running', runId: 1 });
  expect(html).toContain('role="dialog" aria-modal="true" aria-label="片场环境体检"');
  expect(html).toContain('inert=""');
  expect(html).toContain('片场开机自检');
  expect(html).not.toContain('重新体检');
});

it.each([true, false])('已引导 %s，手动轮次优先呈现复查操作', (completed) => {
  const html = render(completed, { status: 'completed', trigger: 'manual', runId: 2 });
  expect(html).toContain('aria-label="片场环境体检"');
  expect(html).toContain('重新体检');
  expect(html).toContain('完成');
});
