import * as React from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DirectorComposerContext, type Send } from '../../../shared/model';
import { fixture } from '../../../shared/testing';
import * as ui from '../../../shared/ui';
import { TimelinePanel } from '../TimelinePanel';

vi.mock('react', { spy: true });
vi.mock('react/jsx-dev-runtime', { spy: true });

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function panel(locked = false) {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const first = view.work.tracks[0]?.clips[0],
    timing = view.timeline.clips[0];
  if (!first || !timing) throw Error('缺少片段');
  const clip = { ...first, locks: { locked, elementIds: [] } };
  const second = {
    ...clip,
    id: 'second',
    title: '片尾',
    range: { startTick: 240000, endTick: 480000 },
  };
  const tracks = view.work.tracks.map((t) =>
    t.kind === 'main' ? { ...t, clips: [clip, second] } : t,
  );
  const clips = [
    timing,
    { ...timing, clipId: second.id, range: second.range, startFrame: 96, endFrame: 192 },
  ];
  const workView = {
    ...view,
    work: { ...view.work, tracks },
    timeline: { ...view.timeline, clips },
  };
  const send = vi.fn<Send>(),
    select = vi.fn(),
    seek = vi.fn();
  const composer = { suggest: vi.fn(), addReference: vi.fn(), setSelectionReferences: vi.fn() };
  const buttons = vi.spyOn(ui, 'Button');
  const events = new EventTarget();
  vi.stubGlobal('window', events);
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubGlobal('HTMLElement', class {});
  // 静态渲染中保留面板的选区和菜单状态，交互后重新渲染以观察实际引用与按钮。
  const state: unknown[] = [1, [], null, null, undefined];
  function draw() {
    vi.clearAllMocks();
    state.forEach((value, i) =>
      vi.mocked(React.useState).mockImplementationOnce(() => [
        value,
        (next: unknown) => {
          state[i] = next;
        },
      ]),
    );
    const html = renderToStaticMarkup(
      <DirectorComposerContext value={composer}>
        <TimelinePanel
          view={workView}
          clip={clip}
          tick={120000}
          select={select}
          seek={seek}
          send={send}
          audition={new Map()}
          toggleAudition={vi.fn()}
        />
      </DirectorComposerContext>,
    );
    vi.mocked(React.useLayoutEffect).mock.calls[0]?.[0]();
    return html;
  }
  const html = draw();
  function button(label: string) {
    const props = buttons.mock.calls.find(
      ([p]) => p['aria-label'] === label || p.role === label,
    )?.[0];
    if (!props) throw Error('缺少按钮 ' + label);
    return props;
  }
  function key(key: string, metaKey = false) {
    events.dispatchEvent(Object.assign(new Event('keydown'), { key, metaKey }));
  }
  return { html, button, send, select, seek, composer, draw, key, buttons };
}

it('无片段拖动、裁切、双击或粘贴入口，快捷键与右键引用不派发编辑命令', () => {
  const { html, button, send, select, composer, draw, key } = panel();
  expect(html).not.toMatch(
    /data-edge|新建轨道|新增轨道|整理重叠|切分|吸附|副本|删除片段|删除空轨道|查看源码/,
  );
  const strip = button('片尾');
  const event = { clientX: 150, clientY: 80, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  for (const action of [
    strip.onPointerDown,
    strip.onPointerMove,
    strip.onPointerUp,
    strip.onDragStart,
    strip.onDrop,
    strip.onDoubleClick,
  ]) {
    if (action) Reflect.apply(action, undefined, [event]);
    expect(action).toBeUndefined();
  }
  Reflect.apply(strip.onClick ?? vi.fn(), undefined, [event]);
  expect(select).toHaveBeenCalledWith('second', 96);
  vi.mocked(React.useEffect).mock.calls[1]?.[0]();
  for (const name of ['b', 'd', 'c', 'v']) key(name, true);
  key('Delete');
  key('Backspace');
  Reflect.apply(strip.onContextMenu ?? vi.fn(), undefined, [event]);
  expect(send).not.toHaveBeenCalled();
  const menu = draw();
  expect(menu.match(/role="menuitem"/g)).toHaveLength(2);
  expect(menu).toContain('引用给导演');
  expect(menu).toContain('这段满意，定稿');
  Reflect.apply(button('menuitem').onClick ?? vi.fn(), undefined, []);
  expect(composer.addReference).toHaveBeenCalledWith({
    kind: 'clip',
    clipId: 'second',
    label: '片尾',
  });
  expect(send).not.toHaveBeenCalled();
});

it('反向拖选时间尺夹紧到片尾，与片段引用并存，单击取消时间段，Esc 清空选中', () => {
  const { composer, draw, select, seek, key } = panel();
  const ruler = vi
    .mocked(jsxDEV)
    .mock.results.map((r) => r.value)
    .find(
      (item): item is React.ReactElement<React.ComponentProps<'div'>> =>
        React.isValidElement<React.ComponentProps<'div'>>(item) &&
        item.props['aria-label'] === '时间标尺',
    );
  if (!ruler) throw Error('缺少时间尺');
  const point = (clientX: number) => ({
    clientX,
    button: 0,
    isPrimary: true,
    currentTarget: {
      setPointerCapture: vi.fn(),
      getBoundingClientRect: () => ({ left: 10, width: 600 }),
    },
  });
  function drag(a: number, b: number) {
    const p = ruler?.props;
    Reflect.apply(p?.onPointerDown ?? vi.fn(), undefined, [point(a)]);
    Reflect.apply(p?.onPointerMove ?? vi.fn(), undefined, [point(b)]);
    Reflect.apply(p?.onPointerUp ?? vi.fn(), undefined, [point(b)]);
  }
  const clip = { kind: 'clip', clipId: 'intro', label: '说明卡' };
  drag(600, 70);
  expect(draw()).toContain('1.0–8.0 秒');
  expect(composer.setSelectionReferences).toHaveBeenCalledWith([
    clip,
    { kind: 'range', range: { startTick: 60000, endTick: 480000 }, label: '1.0–8.0 秒' },
  ]);
  drag(110, 110);
  expect(seek).toHaveBeenCalledOnce();
  draw();
  expect(composer.setSelectionReferences).toHaveBeenCalledWith([clip]);
  drag(110, 210);
  draw();
  vi.mocked(React.useEffect).mock.calls[1]?.[0]();
  key('Escape');
  expect(select).toHaveBeenCalledWith('');
  expect(draw()).not.toContain('1.7–3.3 秒');
});

it.each([true, false])('悬停和多选定稿只修改锁，当前锁定 %s', (locked) => {
  const { button, buttons, send, draw } = panel(locked);
  const type = locked ? 'unlock_clip' : 'lock_clip';
  Reflect.apply(button(locked ? '取消定稿' : '这段满意，定稿').onClick ?? vi.fn(), undefined, []);
  expect(send).toHaveBeenCalledWith({ type: 'command', command: { type, clipId: 'intro' } });
  Reflect.apply(button('片尾').onClick ?? vi.fn(), undefined, [{ metaKey: true }]);
  expect(draw()).toContain((locked ? '取消定稿' : '定稿') + '（2）');
  const batch = buttons.mock.calls.find(
    ([p]) => Array.isArray(p.children) && p.children.includes('（'),
  )?.[0];
  Reflect.apply(batch?.onClick ?? vi.fn(), undefined, []);
  expect(send).toHaveBeenCalledWith({
    type: 'commands',
    commands: [
      { type, clipId: 'intro' },
      { type, clipId: 'second' },
    ],
  });
});

it('空时间轴提示引导到导演', () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const tracks = view.work.tracks.map((t) => ({ ...t, clips: [] }));
  const html = renderToStaticMarkup(
    <TimelinePanel
      view={{ ...view, work: { ...view.work, tracks }, timeline: { clips: [], unresolved: [] } }}
      clip={undefined}
      tick={0}
      select={vi.fn()}
      seek={vi.fn()}
      send={vi.fn()}
      audition={new Map()}
      toggleAudition={vi.fn()}
    />,
  );
  expect(html).toContain(
    '时间轴还是空的。在右侧告诉导演你想做什么，比如“把这几段海边素材剪成 30 秒 Vlog”。',
  );
});
