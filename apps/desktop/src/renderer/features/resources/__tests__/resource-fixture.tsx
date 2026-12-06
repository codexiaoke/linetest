import { type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import type { Send } from '../../../shared/model';

export function resourceProps(status: 'base' | 'preview' = 'base') {
  const { view } = fixture(status);
  if (view.status === 'empty') throw Error('缺少作品');
  return {
    view,
    tick: 90000,
    clip: undefined,
    send: vi.fn<Send>(),
    select: vi.fn(),
    seek: vi.fn(),
  };
}

/** 在 Node 渲染测试中从真实按钮取回事件回调，沿用组件的禁用状态和宿主入口。 */
export function renderActions(element: ReactElement) {
  const buttons = vi.spyOn(ui, 'Button');
  try {
    const html = renderToStaticMarkup(element);
    const actions = buttons.mock.calls.map(([props]) => {
      const text = renderToStaticMarkup(<>{props.children}</>)
        .replace(/<[^>]*>/g, '')
        .trim();
      return { props, text };
    });
    function click(name: string) {
      const action = actions.find(
        ({ props, text }) => name === (props['aria-label'] ?? text) || name === props.title,
      );
      if (!action?.props.onClick || action.props.disabled) throw Error('无法点击：' + name);
      Reflect.apply(action.props.onClick, undefined, []);
    }
    return { html, click };
  } finally {
    buttons.mockRestore();
  }
}
