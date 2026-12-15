import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import type { Send } from '../../../shared/model';

export function resourceProps(status: 'base' | 'preview' = 'base') {
  const { view, templates } = fixture(status);
  if (view.status === 'empty') throw Error('缺少作品');
  return {
    view,
    templates,
    tick: 90000,
    clip: undefined,
    send: vi.fn<Send>(),
    select: vi.fn(),
    seek: vi.fn(),
  };
}

/** 在 Node 静态渲染中取回真实控件事件，提交表单的测试用合成字段代替 DOM。 */
export function renderActions(element: ReactElement) {
  const buttons = vi.spyOn(ui, 'Button');
  const factory = vi.isMockFunction(jsxDEV) ? vi.mocked(jsxDEV).mockClear() : undefined;
  try {
    const html = renderToStaticMarkup(element);
    const forms = (factory?.mock.results ?? [])
      .map((result) => result.value)
      .filter(
        (candidate): candidate is ReactElement<ComponentProps<'form'>> =>
          isValidElement(candidate) && candidate.type === 'form',
      );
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
    async function submit(name: string, fields = new FormData()) {
      const form = forms.find((candidate) => candidate.props['aria-label'] === name);
      if (!form?.props.onSubmit) throw Error('找不到表单：' + name);
      const formData = vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
        return fields;
      });
      try {
        await Reflect.apply(form.props.onSubmit, undefined, [
          { preventDefault: vi.fn(), currentTarget: { reset: vi.fn() } },
        ]);
      } finally {
        formData.mockRestore();
      }
    }
    return { html, click, submit };
  } finally {
    buttons.mockRestore();
    factory?.mockClear();
  }
}
