import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Send } from '../../model';
import { fixture } from '../../testing';
import * as controls from '../controls/Button';
import { WorkGuidePicker } from '../guides/GuidePicker';
import * as popup from '../usePopup';

afterEach(() => vi.restoreAllMocks());

const guide = {
  id: 'blue',
  name: '蓝笔推演 · 知识图解',
  description: '讲解',
  body: '逐步画出要点。',
};
const cover = 'data:image/jpeg;base64,/9j/AA==';

function picker(status: 'base' | 'preview', selected: boolean, libraryBody = guide.body) {
  const { view } = fixture(status);
  if (view.status === 'empty') throw Error('缺少作品');
  const work = selected ? { ...view.work, templateContext: { guide } } : view.work;
  const send = vi.fn<Send>().mockResolvedValue(true);
  const buttons = vi.spyOn(controls, 'Button');
  const html = renderToStaticMarkup(
    <WorkGuidePicker
      view={{ ...view, work }}
      guides={[{ ...guide, body: libraryBody, cover }]}
      send={send}
    />,
  );
  function button(label: string) {
    const props = buttons.mock.calls.find(
      ([p]) => p['aria-label'] === label || p.children === label,
    )?.[0];
    if (!props?.onClick) throw Error('缺少按钮 ' + label);
    const { disabled, onClick } = props;
    return { disabled, click: () => Reflect.apply(onClick, undefined, []) };
  }
  return { html, send, button };
}

function openMenu() {
  const setOpen = vi.fn();
  vi.spyOn(popup, 'usePopup').mockReturnValue({
    open: true,
    trigger: { current: null },
    panel: { current: null },
    setOpen,
  });
  return setOpen;
}

it('未选时从作品顶栏直达模板库，只刷新指导目录', () => {
  const { html, button, send } = picker('base', false);
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('>模板</span>');
  button('选择创作模板').click();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'refresh_template_catalog',
    guidesOnly: true,
  });
});

it('选中后显示短名，展开可核对完整指导并切换模板', () => {
  const close = openMenu();
  const { html, button, send } = picker('base', true);
  expect(html).toContain('aria-label="创作模板，蓝笔推演 · 知识图解"');
  expect(html).toContain('>蓝笔推演</span>');
  expect(html).toContain('<strong>' + guide.name + '</strong>');
  expect(html).toContain(cover);
  expect(html).toContain(guide.body);
  button('更换模板').click();
  expect(close).toHaveBeenCalledWith(false);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'refresh_template_catalog',
    guidesOnly: true,
  });
});

it('库里同名模板变更后仍显示作品副本，直接移除不会删除模板库条目', () => {
  openMenu();
  const { html, button, send } = picker('base', true, '改成红色。');
  expect(html).toContain(guide.body);
  expect(html).not.toContain(cover);
  button('移除模板').click();
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'set_creative_guide', id: null });
});

it('试看时允许看指导，禁止选择、更换或移除', () => {
  expect(picker('preview', false).button('选择创作模板').disabled).toBe(true);
  openMenu();
  const { html, button } = picker('preview', true);
  expect(html).toContain(guide.body);
  expect(button('更换模板').disabled).toBe(true);
  expect(button('移除模板').disabled).toBe(true);
});
