import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { WORK_VISUAL_THEME_PRESETS } from '@linetest/contracts';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import * as popup from '../../../shared/ui/usePopup';
import { TopToolbar } from '../TopToolbar';

afterEach(() => vi.restoreAllMocks());

it.each(['base', 'preview'] as const)('成片风格在 %s 状态按宿主快照展示与派发', (status) => {
  const snapshot = fixture(status);
  const view = snapshot.view;
  if (view.status === 'empty') throw Error('缺少合成作品');
  const send = vi.fn();
  vi.spyOn(popup, 'usePopup').mockReturnValue({
    open: true,
    setOpen: vi.fn(),
    trigger: createRef(),
    panel: createRef(),
  });
  const buttons = vi.spyOn(ui, 'Button');
  const html = renderToStaticMarkup(
    <TopToolbar
      snapshot={snapshot}
      view={{ ...view, work: { ...view.work, visualTheme: WORK_VISUAL_THEME_PRESETS[2].theme } }}
      tick={0}
      send={send}
      openSettings={vi.fn()}
      session={{ position: { frame: 0, prompterOpen: false }, update: vi.fn() }}
    />,
  );
  if (status === 'preview') {
    expect(
      buttons.mock.calls.some(
        ([props]) => props.disabled && props.title === '退出试看后可切换成片风格',
      ),
    ).toBe(true);
    expect(html).not.toContain('工程蓝图');
    return;
  }
  expect(html).toContain('仅改变视频成片画面，不影响软件深浅外观');
  for (const preset of WORK_VISUAL_THEME_PRESETS) {
    const action = buttons.mock.calls.find(([p]) => p['aria-label'] === preset.label)?.[0];
    expect(action?.['aria-pressed']).toBe(preset.id === 'blueprint');
    expect(html).toContain(preset.description);
    if (!action?.onClick) throw Error('缺少成片风格按钮');
    Reflect.apply(action.onClick, undefined, []);
    expect(send).toHaveBeenLastCalledWith({
      type: 'command',
      command: { type: 'set_visual_theme', visualTheme: preset.theme },
    });
  }
  expect(html).toContain('经典底条');
  expect(html).toContain('圆角胶囊');
});
