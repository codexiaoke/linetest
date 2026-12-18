import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { templates } from './template-fixture';
import type { Send } from '../../../shared/model';
import * as ui from '../../../shared/ui';
import { BlueprintGallery } from '../BlueprintGallery';

vi.mock('react', { spy: true });

it('个人模板列表不展示内置项，取消删除不发送，确认后只发配方标识', async () => {
  const send = vi.fn<Send>().mockResolvedValue(true);
  let confirmId: unknown;
  function draw() {
    vi.mocked(React.useState)
      .mockImplementationOnce(() => ['all', vi.fn()])
      .mockImplementationOnce(() => [
        confirmId,
        (value: unknown) => {
          confirmId = value;
        },
      ]);
    const buttons = vi.spyOn(ui, 'Button');
    const html = renderToStaticMarkup(
      <BlueprintGallery
        templates={templates}
        selected={undefined}
        creating={false}
        onStart={vi.fn()}
        onSelect={vi.fn()}
        send={send}
      />,
    );
    const actions = buttons.mock.calls.map(([props]) => props);
    buttons.mockRestore();
    return {
      html,
      async click(label: string) {
        const action = actions.find((p) => (p['aria-label'] ?? p.children) === label);
        if (!action?.onClick || action.disabled) throw Error(label);
        await Reflect.apply(action.onClick, undefined, []);
      },
    };
  }
  const first = draw();
  expect(first.html).not.toContain('新品登场');
  expect(first.html).not.toContain('确认删除');
  expect(first.html).not.toContain('模板题材');
  await first.click('删除 漫游');
  await draw().click('取消');
  expect(send).not.toHaveBeenCalled();
  await draw().click('删除 漫游');
  await draw().click('确认删除 漫游');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'delete_user_template',
    kind: 'blueprint',
    id: 'tour',
  });
});

it('只显示个人模板实际包含的题材，筛选后可见对应的模板', () => {
  const [builtin] = templates.blueprints;
  if (!builtin) throw Error('缺少内置模板');
  const blueprints = [
    ...templates.blueprints,
    { ...builtin, source: 'user' as const, id: 'camera', name: '相机' },
  ];
  vi.mocked(React.useState).mockImplementationOnce(() => ['product_demo', vi.fn()]);
  const html = renderToStaticMarkup(
    <BlueprintGallery
      templates={{ ...templates, blueprints }}
      selected={undefined}
      creating={false}
      onStart={vi.fn()}
      onSelect={vi.fn()}
      send={vi.fn()}
    />,
  );
  expect(html).toContain('旅行 Vlog');
  expect(html).toContain('产品演示');
  expect(html).not.toMatch(/资讯观点|新品登场|漫游/);
  expect(html).toContain('相机');
});
