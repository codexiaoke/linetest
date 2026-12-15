import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { GeneralSettings } from '../GeneralSettings';

afterEach(() => vi.restoreAllMocks());

function settings(patch: Partial<WorkbenchSnapshot['preflight']>) {
  const base = fixture('empty', 'light');
  const snapshot = { ...base, preflight: { ...base.preflight, ...patch } };
  const send = vi.fn().mockResolvedValue(true);
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <GeneralSettings
      snapshot={snapshot}
      themeChoice={undefined}
      savingTheme={false}
      onChangeTheme={vi.fn()}
      send={send}
    />,
  );
  const button = buttons.mock.calls.find(
    ([props]) => props.children === '重新运行环境体检' || props.children === '正在体检…',
  )?.[0];
  return { html, send, button };
}

it('通用设置在外观后显示硬件档位、四项摘要和手动体检入口', async () => {
  const { html, send, button } = settings({
    status: 'completed',
    runId: 1,
    compute: {
      cpuModel: 'Apple M4',
      memoryGb: 24,
      diskFreeBytes: 142 * 1024 ** 3,
      diskTargetPath: '/synthetic',
      isAppleSilicon: true,
      platform: 'darwin',
      arch: 'arm64',
      cpuCores: 10,
      recommendedTier: 'full',
    },
  });
  expect(html).toMatch(/aria-label="外观".*片场环境体检.*窗口与提醒/s);
  for (const text of [
    '本地全量推荐',
    'Apple M4 · 24 GB 内存 · 可用 142 GB',
    '计算与存储',
    '音视频引擎',
    'AI 导演',
    '声音与模型库',
    '重新运行环境体检',
  ])
    expect(html).toContain(text);
  if (!button?.onClick || button.disabled) throw Error('缺少复查入口');
  await Reflect.apply(button.onClick, undefined, []);
  expect(send.mock.calls).toEqual([[{ type: 'run_environment_preflight' }]]);
});

it('尚未运行时不推断硬件档位', () => {
  const { html } = settings({});
  expect(html).toContain('尚未运行环境体检');
  expect(html).not.toContain('本地全量推荐');
});

it('运行中禁用重复派发', () => {
  const { html, button } = settings({ status: 'running', runId: 2 });
  expect(button?.disabled).toBe(true);
  expect(html).toContain('正在体检…');
});
