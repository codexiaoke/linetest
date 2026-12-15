import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { ClipSchema, DesktopRequestSchema } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { ClipSourceDialog } from '../ClipSourceDialog';
import { TopToolbar, type ToolbarPanel } from '../TopToolbar';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });

afterEach(() => {
  vi.mocked(React.useState).mockReset();
  vi.restoreAllMocks();
});

const clip = ClipSchema.parse({
  id: 'one',
  title: '雨夜',
  range: { startTick: 0, endTick: 60000 },
  activeTakeId: 'rain',
  takes: [
    {
      id: 'rain',
      label: '夜景',
      payload: {
        kind: 'custom_scene',
        path: 'scenes/rain.ts',
        props: { heading: '未公开的参数值', speed: 2 },
      },
    },
  ],
  locks: { locked: false, elementIds: [] },
});
const details = { name: '片头', tagline: '海边', description: '浪花与标题' };

/** 回放控件写回的状态，用合成字段提交当前弹窗真实表单。 */
function draw(element: React.ReactElement, states: unknown[]) {
  states.forEach((state, index) =>
    vi.mocked(React.useState).mockImplementationOnce(() => [
      state,
      (next: unknown) => {
        states[index] = typeof next === 'function' ? next(states[index]) : next;
      },
    ]),
  );
  const buttons = vi.spyOn(ui, 'Button');
  const factory = vi.mocked(jsxDEV).mockClear();
  const html = renderToStaticMarkup(element);
  const form = factory.mock.results
    .map(({ value }) => value)
    .find(
      (el): el is React.ReactElement<React.ComponentProps<'form'>> =>
        React.isValidElement(el) && el.type === 'form',
    );
  const actions = buttons.mock.calls.map(([props]) => props);
  buttons.mockRestore();
  return {
    html,
    click(label: string) {
      const button = actions.find((action) => action.children === label);
      if (!button?.onClick || button.disabled) throw Error(label);
      Reflect.apply(button.onClick, undefined, []);
    },
    async submit(values: Record<string, string>) {
      if (!form?.props.onSubmit) throw Error('没有保存表单');
      const fields = new FormData();
      for (const [key, value] of Object.entries(values)) fields.set(key, value);
      const stub = vi.spyOn(globalThis, 'FormData').mockImplementation(function () {
        return fields;
      });
      try {
        await Reflect.apply(form.props.onSubmit, undefined, [{ preventDefault: vi.fn() }]);
      } finally {
        stub.mockRestore();
      }
    },
  };
}

it('源码窗口只在可编辑时允许保存，拒绝空白并保留失败的草稿', async () => {
  const send = vi
    .fn<Send>()
    .mockRejectedValueOnce(Error('画件未通过帧确定性检查'))
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const page = <ClipSourceDialog clip={clip} send={send} editable close={vi.fn()} />;
  const states: unknown[] = [false];
  expect(draw(<ClipSourceDialog clip={clip} send={send} close={vi.fn()} />, []).html).not.toContain(
    '存为画件模板',
  );
  draw(page, states).click('存为画件模板');
  states.push('', true, false, null, ['general'], false, '');
  const form = draw(page, states);
  expect(form.html).toContain('存为我的画件模板');
  expect(form.html).toContain('value="雨夜"');
  expect(form.html).toContain('heading、speed');
  expect(form.html).not.toContain('未公开的参数值');
  const values = { ...details, category: 'stage' };
  await form.submit({ ...values, name: '  ' });
  expect(send).not.toHaveBeenCalled();
  expect(draw(page, states).html).toContain('请填写画件名称');
  form.click('口播');
  await draw(page, states).submit(values);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    DesktopRequestSchema.parse({
      type: 'save_clip_as_component_template',
      clipId: 'one',
      takeId: 'rain',
      ...values,
      genres: ['general', 'talking_head'],
    }),
  );
  expect(draw(page, states).html).toContain('画件未通过帧确定性检查');
  await draw(page, states).submit(values);
  expect(states[0]).toBe(true);
  await draw(page, states).submit(values);
  expect(states[0]).toBe(false);
});

function toolbar(status: 'base' | 'preview', emptyMain = false) {
  const snapshot = fixture(status);
  if (snapshot.view.status === 'empty') throw Error();
  const { work } = snapshot.view;
  const view = {
    ...snapshot.view,
    work: emptyMain ? { ...work, tracks: work.tracks.filter((t) => t.kind !== 'main') } : work,
  };
  const send = vi.fn<Send>().mockResolvedValue(true);
  const onPanelChange = vi.fn<(next: ToolbarPanel) => void>();
  const render = (panel: ToolbarPanel) =>
    draw(
      <TopToolbar
        snapshot={snapshot}
        view={view}
        send={send}
        tick={0}
        openSettings={vi.fn()}
        session={{ position: { frame: 0, prompterOpen: false }, update: vi.fn() }}
        panel={panel}
        onPanelChange={onPanelChange}
      />,
      [],
    );
  const menu = vi.spyOn(ui, 'DropdownMenu');
  render(null);
  const item = menu.mock.lastCall?.[0].items.find((entry) => entry.label === '存为我的成片模板…');
  menu.mockRestore();
  return { item, render, send, onPanelChange };
}

it('更多菜单仅在正式作品有主轨画面时可保存配方，提交成功关闭弹窗', async () => {
  expect(toolbar('preview').item).toBeUndefined();
  expect(toolbar('base', true).item).toBeUndefined();
  const { item, render, send, onPanelChange } = toolbar('base');
  item?.run();
  expect(onPanelChange).toHaveBeenCalledWith('save_blueprint');
  const form = render(onPanelChange.mock.lastCall?.[0] ?? null);
  expect(form.html).toContain('value="队列演示"');
  const values = {
    ...details,
    genre: 'explainer',
    directorNotes: '先演示',
    examplePrompt: '介绍队列',
  };
  await form.submit(values);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    DesktopRequestSchema.parse({ type: 'save_work_as_blueprint', ...values }),
  );
  expect(onPanelChange).toHaveBeenLastCalledWith(null);
});
