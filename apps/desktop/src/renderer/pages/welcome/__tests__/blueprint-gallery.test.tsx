import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { TemplateCatalogSnapshotSchema } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import * as ui from '../../../shared/ui';
import { BlueprintGallery } from '../BlueprintGallery';

vi.mock('react', { spy: true });

it('配方卡只允许删除个人项，取消不发送，确认后只发配方标识', async () => {
  const recipe = {
    id: 'demo',
    source: 'builtin',
    version: '1.0.0',
    license: 'MIT',
    name: '内置短片',
    tagline: '展示卖点',
    description: '产品短片',
    tags: [],
    genre: 'general',
    defaultAspectRatio: '9:16',
    supportedAspectRatios: ['9:16', '16:9'],
    defaultStyleKitId: 'style_deep_space',
    recommendedComponentIds: ['html_bento_showcase'],
    beats: [{ role: 'hook', label: '开场', targetSeconds: 3, note: '展示产品' }],
    directorNotes: '近景',
    examplePrompt: '介绍我的新相机',
  };
  const templates = TemplateCatalogSnapshotSchema.parse({
    components: [],
    styleKits: [],
    blueprints: [recipe, { ...recipe, source: 'user', id: 'my_demo', name: '我的短片' }],
  });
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
  expect(first.html).not.toContain('删除 内置短片');
  expect(first.html).not.toContain('确认删除');
  await first.click('删除 我的短片');
  await draw().click('取消');
  expect(send).not.toHaveBeenCalled();
  await draw().click('删除 我的短片');
  await draw().click('确认删除 我的短片');
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: 'delete_user_template',
    kind: 'blueprint',
    id: 'my_demo',
  });
});
