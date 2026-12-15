import { createRef } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Film01Icon } from '@hugeicons/core-free-icons';
import { Dialog, DropdownMenu, Select, Slider, Switch, ErrorContext } from '..';
import { nextOptionIndex } from '../keyboard';
import * as popup from '../usePopup';
import dialogCss from '../overlays/Dialog.module.css#source?raw';

afterEach(() => vi.restoreAllMocks());
// SSR 不建立浏览器顶层窗口；固定展开态，检查与真实交互共用的选项、分组及焦点语义。
function expanded() {
  vi.spyOn(popup, 'usePopup').mockReturnValue({
    open: true,
    setOpen: vi.fn(),
    trigger: createRef<HTMLButtonElement>(),
    panel: createRef<HTMLDivElement>(),
  });
}
it('选择器分别标记当前值、禁用项及表单提交值', () => {
  expanded();
  const html = render(
    <Select
      aria-label="画幅"
      name="aspect"
      value="portrait"
      options={[
        { value: 'disabled', label: '停用', disabled: true },
        { value: 'portrait', label: '竖屏' },
      ]}
    />,
  );
  expect(html).toMatch(/role="combobox"[^>]*aria-label="画幅"[^>]*aria-expanded="true"/);
  expect(html).toMatch(/type="hidden"[^>]*value="portrait"/);
  expect(html).toContain('role="listbox"');
  expect(html).toContain('data-popup-backdrop=""');
  expect(html).toMatch(/role="option"[^>]*aria-disabled="true"[^>]*>停用/);
  expect(html).toMatch(/role="option"[^>]*aria-selected="true"[^>]*>竖屏/);
});
it('更多菜单在展开后提供可识别的动作、分组和开关状态', () => {
  const menu = (
    <DropdownMenu
      label="更多"
      items={[
        { label: '打开作品', icon: Film01Icon, run: vi.fn() },
        { label: '提词器', icon: Film01Icon, checked: true, groupStart: true, run: vi.fn() },
      ]}
    />
  );
  expect(render(menu)).not.toContain('role="menuitem"');
  expanded();
  const html = render(menu);
  for (const text of [
    'data-popup-backdrop=""',
    'role="menu"',
    'role="menuitem"',
    'role="menuitemcheckbox"',
    'aria-checked="true"',
    'role="separator"',
  ])
    expect(html).toContain(text);
});
it('滑块提供可读的范围、当前位置和禁用焦点顺序', () => {
  const html = render(
    <Slider
      aria-label="时间轴缩放"
      min={1}
      max={8}
      step={0.25}
      value={2.5}
      disabled
      onChange={vi.fn()}
    />,
  );
  for (const text of [
    'role="slider"',
    'aria-valuemin="1"',
    'aria-valuemax="8"',
    'aria-valuenow="2.5"',
    'tabindex="-1"',
    'aria-disabled="true"',
  ])
    expect(html).toContain(text);
});
it.each([true, false])('开关准确表示宿主状态 %s 并保留按钮键盘语义', (checked) => {
  const html = render(<Switch aria-label="启用" checked={checked} onChange={vi.fn()} />);
  expect(html).toMatch(/^<button type="button" role="switch"/);
  expect(html).toContain('aria-checked="' + checked + '"');
});
it('模态框由标题命名，保留关闭按钮和操作错误', () => {
  const html = render(
    <ErrorContext.Provider value={{ message: '路径不存在', dismiss: vi.fn() }}>
      <Dialog title="新建作品" close={vi.fn()}>
        作品标题
      </Dialog>
    </ErrorContext.Provider>,
  );
  const id = html.match(/aria-labelledby="([^"]+)"/)?.[1];
  expect(html).toContain('role="dialog" aria-modal="true"');
  expect(html).toContain('<h2 id="' + id + '">新建作品</h2>');
  expect(html).toContain('aria-label="关闭窗口"');
  expect(html).toMatch(/role="alert"[\s\S]*路径不存在[\s\S]*作品标题<\/div><\/section>/);
});

it('菜单方向键循环，选择器在首尾停住，分段只响应自身方向', () => {
  expect(
    nextOptionIndex({ key: 'ArrowUp', index: 0, count: 3, axis: 'vertical', wrap: true }),
  ).toBe(2);
  expect(
    nextOptionIndex({ key: 'ArrowUp', index: 0, count: 3, axis: 'vertical', wrap: false }),
  ).toBe(0);
  expect(
    nextOptionIndex({ key: 'ArrowDown', index: 2, count: 3, axis: 'vertical', wrap: true }),
  ).toBe(0);
  expect(
    nextOptionIndex({ key: 'ArrowDown', index: 2, count: 3, axis: 'vertical', wrap: false }),
  ).toBe(2);
  expect(nextOptionIndex({ key: 'End', index: 0, count: 3, axis: 'horizontal', wrap: true })).toBe(
    2,
  );
  expect(nextOptionIndex({ key: 'Home', index: 2, count: 3, axis: 'horizontal', wrap: true })).toBe(
    0,
  );
  expect(
    nextOptionIndex({ key: 'ArrowUp', index: 1, count: 3, axis: 'horizontal', wrap: true }),
  ).toBeUndefined();
});

it('模态框与遮罩覆盖顶栏时仍能接收点击', () => {
  expect(dialogCss).toMatch(/\.overlay\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  expect(dialogCss).toMatch(/\.dialog\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
});
